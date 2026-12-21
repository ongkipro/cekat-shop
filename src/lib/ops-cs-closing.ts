/**
 * Idempotent Operations API write path for orthogonal CS closing status
 * (PRD A50, REQ-297, ADR-039, Csai DEC-014).
 *
 * Updates ONLY `cs_closing_status`, `cs_closed_at`, and `updated_at` — never
 * mutating `payment_status`, `shipping_status`, `confirmed_at`, Mengantar
 * dispatch, or `capi_event_outbox`. Emits `order.cs_closing_changed` with
 * `changed_by = 'integration'` so Csai suppresses echoes of its own writes.
 */

import {
  deriveEffectiveCsClosing,
  effectiveCsClosingSql,
  isCsClosingStatus,
  isOrderVoidForCs,
  type CsClosingStatus,
  type EffectiveCsClosingStatus,
} from "./order-cs-state.ts";
import { OPS_ORDER_COLUMNS, serializeOpsOrder, type OpsOrderRow } from "./ops-order.ts";
import { scheduleOrderEvent } from "../plugins/registry.ts";

export const OPS_CS_CLOSING_OPERATION = "ops.orderCsClosing";
export const OPS_IDEMPOTENCY_RETENTION_HOURS = 48;

const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]{1,128}$/;
const EXPECTED_STATUS_VALUES: readonly EffectiveCsClosingStatus[] = [
  "open",
  "closed",
  "lost",
  "void",
];

type IdempotencyRow = {
  request_hash: string;
  response_status: number;
  response_body: string;
  expires_at: string;
};

export type OpsCsClosingOutcome =
  | { ok: true; status: number; rawBody: string; replayed: boolean }
  | { ok: false; status: number; code: string; message: string };

export function parseIdempotencyKeyHeader(
  headerValue: string | null,
): { ok: true; key: string } | { ok: false; code: string; message: string } {
  if (headerValue === null || headerValue.trim() === "") {
    return {
      ok: false,
      code: "IDEMPOTENCY_KEY_REQUIRED",
      message: "Header Idempotency-Key wajib diisi (1–128 karakter ASCII).",
    };
  }
  const key = headerValue.trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    return {
      ok: false,
      code: "IDEMPOTENCY_KEY_INVALID",
      message: "Header Idempotency-Key harus 1–128 karakter ASCII tanpa spasi.",
    };
  }
  return { ok: true, key };
}

export function parseOpsCsClosingBody(
  body: unknown,
):
  | {
      ok: true;
      csClosingStatus: CsClosingStatus;
      expectedPreviousStatus: EffectiveCsClosingStatus | null;
    }
  | { ok: false; code: string; message: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, code: "VALIDATION_ERROR", message: "Payload JSON tidak valid." };
  }
  const record = body as Record<string, unknown>;
  if (!isCsClosingStatus(record.cs_closing_status)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "cs_closing_status harus open, closed, atau lost.",
    };
  }
  let expectedPreviousStatus: EffectiveCsClosingStatus | null = null;
  if (record.expected_previous_status !== undefined && record.expected_previous_status !== null) {
    if (
      typeof record.expected_previous_status !== "string" ||
      !(EXPECTED_STATUS_VALUES as readonly string[]).includes(record.expected_previous_status)
    ) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: "expected_previous_status harus open, closed, lost, atau void.",
      };
    }
    expectedPreviousStatus = record.expected_previous_status as EffectiveCsClosingStatus;
  }
  return {
    ok: true,
    csClosingStatus: record.cs_closing_status,
    expectedPreviousStatus,
  };
}

/**
 * Strips all `ops:orders:read_pii`-gated fields from a cached response envelope
 * so revoking `ops:orders:read_pii` on an API key immediately takes effect even
 * for 48h idempotency replays.
 */
function sanitizeReplayedBody(rawBody: string, pii: boolean): string {
  if (pii) return rawBody;
  try {
    const parsed = JSON.parse(rawBody) as { success?: boolean; data?: Record<string, unknown> };
    const order = parsed?.data;
    if (!order || typeof order !== "object") return rawBody;
    delete order.customer;
    if (order.cs && typeof order.cs === "object") {
      delete (order.cs as Record<string, unknown>).assigned_whatsapp_phone;
    }
    if (order.attribution && typeof order.attribution === "object") {
      delete (order.attribution as Record<string, unknown>).click_ids;
    }
    if (order.payment && typeof order.payment === "object") {
      delete (order.payment as Record<string, unknown>).switched_by;
    }
    return JSON.stringify(parsed);
  } catch {
    return rawBody;
  }
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function readActiveIdempotency(
  database: D1Database,
  apiKeyId: number,
  idempotencyKey: string,
  nowIso: string,
) {
  return database
    .prepare(
      `SELECT request_hash, response_status, response_body, expires_at
         FROM ops_idempotency_keys
        WHERE api_key_id = ?
          AND operation = ?
          AND idempotency_key = ?
          AND expires_at > ?
        LIMIT 1`,
    )
    .bind(apiKeyId, OPS_CS_CLOSING_OPERATION, idempotencyKey, nowIso)
    .first<IdempotencyRow>();
}

export async function applyOpsOrderCsClosing(params: {
  database: D1Database;
  apiKeyId: number;
  pii: boolean;
  orderNumber: string;
  idempotencyKeyHeader: string | null;
  body: unknown;
  locals?: App.Locals;
  now?: Date;
}): Promise<OpsCsClosingOutcome> {
  const keyParsed = parseIdempotencyKeyHeader(params.idempotencyKeyHeader);
  if (!keyParsed.ok) {
    return { ok: false, status: 400, code: keyParsed.code, message: keyParsed.message };
  }
  const bodyParsed = parseOpsCsClosingBody(params.body);
  if (!bodyParsed.ok) {
    return { ok: false, status: 400, code: bodyParsed.code, message: bodyParsed.message };
  }

  const normalizedNumber = params.orderNumber.trim().toUpperCase().slice(0, 40);
  if (!normalizedNumber) {
    return { ok: false, status: 404, code: "ORDER_NOT_FOUND", message: "Order tidak ditemukan." };
  }

  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const requestHash = await sha256Hex(
    JSON.stringify({
      number: normalizedNumber,
      cs_closing_status: bodyParsed.csClosingStatus,
      expected_previous_status: bodyParsed.expectedPreviousStatus,
    }),
  );

  // 1. Check existing idempotency ledger entry first (stripping PII if caller lacks read_pii).
  const existing = await readActiveIdempotency(
    params.database,
    params.apiKeyId,
    keyParsed.key,
    nowIso,
  );
  if (existing) {
    if (existing.request_hash !== requestHash) {
      return {
        ok: false,
        status: 409,
        code: "IDEMPOTENCY_KEY_CONFLICT",
        message: "Idempotency-Key sudah digunakan dengan payload atau target order berbeda.",
      };
    }
    return {
      ok: true,
      status: Number(existing.response_status) || 200,
      rawBody: sanitizeReplayedBody(existing.response_body, params.pii),
      replayed: true,
    };
  }

  // 2. Load order and validate preconditions.
  const row = await params.database
    .prepare(`SELECT ${OPS_ORDER_COLUMNS} FROM orders o WHERE o.order_number = ? LIMIT 1`)
    .bind(normalizedNumber)
    .first<OpsOrderRow>();
  if (!row) {
    return { ok: false, status: 404, code: "ORDER_NOT_FOUND", message: "Order tidak ditemukan." };
  }

  if (
    row.shipping_status === "abandoned" ||
    isOrderVoidForCs({
      shippingStatus: row.shipping_status,
      stockRestoredAt: row.stock_restored_at,
    })
  ) {
    return {
      ok: false,
      status: 409,
      code: "ORDER_VOID",
      message: "Pesanan batal, retur, atau abandoned tidak dapat diubah status closing CS-nya.",
    };
  }

  const previousEffective = deriveEffectiveCsClosing({
    shippingStatus: row.shipping_status,
    paymentStatus: row.payment_status,
    stockRestoredAt: row.stock_restored_at,
    csClosingStatus: row.cs_closing_status,
  });

  if (
    bodyParsed.expectedPreviousStatus !== null &&
    bodyParsed.expectedPreviousStatus !== previousEffective
  ) {
    return {
      ok: false,
      status: 409,
      code: "STATUS_CONFLICT",
      message: `Status closing CS saat ini adalah '${previousEffective}', bukan '${bodyParsed.expectedPreviousStatus}'.`,
    };
  }

  const nextClosing = bodyParsed.csClosingStatus;
  const nextClosedAt = nextClosing === "closed" ? nowIso : null;
  const expiresAt = new Date(
    now.getTime() + OPS_IDEMPOTENCY_RETENTION_HOURS * 3_600_000,
  ).toISOString();

  const updatedRow: OpsOrderRow = {
    ...row,
    cs_closing_status: nextClosing,
    cs_closed_at: nextClosedAt,
    updated_at: nowIso,
  };
  const serialized = serializeOpsOrder(updatedRow, { pii: params.pii });
  const responseTemplate = JSON.stringify({ success: true, data: serialized });

  // Build atomic SQL guard: enforces optimistic lock (`expected_previous_status`)
  // and void exclusion inside the same D1 transaction, and inserts the
  // idempotency ledger entry ONLY when the UPDATE actually took effect.
  const expectedClause =
    bodyParsed.expectedPreviousStatus !== null
      ? ` AND ${effectiveCsClosingSql("orders")} = ?`
      : "";
  const updateBinds: unknown[] = [nextClosing, nextClosedAt, nowIso, row.id];
  if (bodyParsed.expectedPreviousStatus !== null) {
    updateBinds.push(bodyParsed.expectedPreviousStatus);
  }

  let rawBody: string | undefined;
  try {
    const batchResults = await params.database.batch<{ response_body: string }>([
      params.database
        .prepare(
          `DELETE FROM ops_idempotency_keys
            WHERE api_key_id = ?
              AND operation = ?
              AND idempotency_key = ?
              AND expires_at <= ?`,
        )
        .bind(params.apiKeyId, OPS_CS_CLOSING_OPERATION, keyParsed.key, nowIso),
      params.database
        .prepare(
          `UPDATE orders
              SET cs_closing_status = ?,
                  cs_closed_at = ?,
                  updated_at = ?
            WHERE id = ?
              AND stock_restored_at IS NULL
              AND shipping_status NOT IN ('cancelled', 'returned', 'abandoned')${expectedClause}`,
        )
        .bind(...updateBinds),
      // Keep adjacent to UPDATE: changes() counts its direct rows, not trigger
      // writes. Migration 0075 can restamp updated_at, so read it after triggers
      // and return the exact receipt that a retry will see.
      params.database
        .prepare(
          `INSERT INTO ops_idempotency_keys
             (api_key_id, operation, idempotency_key, request_hash, response_status, response_body, created_at, expires_at)
           SELECT ?, ?, ?, ?, 200, json_set(?, '$.data.updated_at', updated_at), ?, ?
             FROM orders
            WHERE id = ? AND changes() = 1
           RETURNING response_body`,
        )
        .bind(
          params.apiKeyId,
          OPS_CS_CLOSING_OPERATION,
          keyParsed.key,
          requestHash,
          responseTemplate,
          nowIso,
          expiresAt,
          row.id,
        ),
    ]);

    rawBody = batchResults[2].results[0]?.response_body;
  } catch (error) {
    // Handle concurrent duplicate race cleanly via the unique PK on ops_idempotency_keys.
    const raced = await readActiveIdempotency(
      params.database,
      params.apiKeyId,
      keyParsed.key,
      nowIso,
    );
    if (raced) {
      if (raced.request_hash !== requestHash) {
        return {
          ok: false,
          status: 409,
          code: "IDEMPOTENCY_KEY_CONFLICT",
          message: "Idempotency-Key sudah digunakan dengan payload atau target order berbeda.",
        };
      }
      return {
        ok: true,
        status: Number(raced.response_status) || 200,
        rawBody: sanitizeReplayedBody(raced.response_body, params.pii),
        replayed: true,
      };
    }
    throw error;
  }

  if (!rawBody) {
    // Either a genuine duplicate won a race or the order transitioned before our batch.
    const raced = await readActiveIdempotency(
      params.database,
      params.apiKeyId,
      keyParsed.key,
      nowIso,
    );
    if (raced) {
      if (raced.request_hash !== requestHash) {
        return {
          ok: false,
          status: 409,
          code: "IDEMPOTENCY_KEY_CONFLICT",
          message: "Idempotency-Key sudah digunakan dengan payload atau target order berbeda.",
        };
      }
      return {
        ok: true,
        status: Number(raced.response_status) || 200,
        rawBody: sanitizeReplayedBody(raced.response_body, params.pii),
        replayed: true,
      };
    }
    const latest = await params.database
      .prepare(
        `SELECT shipping_status, payment_status, stock_restored_at, cs_closing_status
           FROM orders WHERE id = ? LIMIT 1`,
      )
      .bind(row.id)
      .first<{
        shipping_status: string;
        payment_status: string;
        stock_restored_at: string | null;
        cs_closing_status: string | null;
      }>();
    if (
      !latest ||
      latest.shipping_status === "abandoned" ||
      isOrderVoidForCs({
        shippingStatus: latest.shipping_status,
        stockRestoredAt: latest.stock_restored_at,
      })
    ) {
      return {
        ok: false,
        status: 409,
        code: "ORDER_VOID",
        message: "Status order berubah menjadi batal/retur saat diproses.",
      };
    }
    const latestEffective = deriveEffectiveCsClosing({
      shippingStatus: latest.shipping_status,
      paymentStatus: latest.payment_status,
      stockRestoredAt: latest.stock_restored_at,
      csClosingStatus: latest.cs_closing_status,
    });
    return {
      ok: false,
      status: 409,
      code: "STATUS_CONFLICT",
      message: `Status closing CS berubah menjadi '${latestEffective}' sebelum permintaan diproses.`,
    };
  }

  // 4. Emit outbound webhook with provenance `changed_by = 'integration'` (non-blocking).
  scheduleOrderEvent(
    params.database,
    {
      type: "order.cs_closing_changed",
      orderId: row.id,
      changedBy: "integration",
      previousStatus: previousEffective,
    },
    params.locals,
  );

  return { ok: true, status: 200, rawBody, replayed: false };
}

/** Hourly cron cleanup: purge expired idempotency entries past their 48h retention window. */
export async function purgeExpiredOpsIdempotencyKeys(
  database: D1Database,
  now = new Date(),
): Promise<number> {
  const result = await database
    .prepare("DELETE FROM ops_idempotency_keys WHERE expires_at <= ?")
    .bind(now.toISOString())
    .run();
  return Number(result.meta?.changes ?? 0);
}
