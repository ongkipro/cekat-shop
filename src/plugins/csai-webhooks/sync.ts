/**
 * Signed outbound webhook delivery engine for the `csai-webhooks` plugin
 * (PRD A50, REQ-295, ADR-028, ADR-035).
 *
 * Events:
 *  - order.created (immediate via waitUntil, never blocking checkout)
 *  - abandoned.captured (cron only, after configurable 15..30 min grace period while still abandoned)
 *  - payment.received
 *  - shipment.status_updated
 *  - order.cancelled
 *  - order.cs_closing_changed (carries changed_by: 'operator' | 'integration' for echo suppression)
 *
 * Every delivery is logged in `plugin_csai_webhook_deliveries` keyed by `unique_id`,
 * signed with `X-AdsBook-Signature: sha256=<hex(HMAC_SHA256("{timestamp}.{raw_body}"))>`,
 * leased against overlapping cron retries, scrubbed of buyer PII on terminal state,
 * and retried with exponential backoff across the full 24h window via `onCron`.
 */

import { parseClickIds } from "../../lib/click-ids.ts";
import { deriveEffectiveCsClosing } from "../../lib/order-cs-state.ts";
import { parseTrafficSource } from "../../lib/traffic-source.ts";
import {
  maskCsaiWebhookUrl,
  signCsaiWebhookBody,
  validateWebhookEndpointUrl,
} from "./sign.ts";

export const CSAI_WEBHOOK_RETRY_WINDOW_HOURS = 24;
export const CSAI_WEBHOOK_MAX_ATTEMPTS = 8;
export const CSAI_WEBHOOK_LOG_RETENTION_DAYS = 14;
export const CSAI_ABANDONED_GRACE_MIN = 15;
export const CSAI_ABANDONED_GRACE_MAX = 30;
export const CSAI_ABANDONED_GRACE_DEFAULT = 20;

const PUSH_TIMEOUT_MS = 10_000;
const IN_FLIGHT_LEASE_MS = 60_000;
const MAX_ERROR_BODY_BYTES = 1024;
const DRAIN_BATCH = 50;
// Spans the full 24h window on an hourly cron without dead slots.
const BACKOFF_MINUTES = [2, 10, 30, 60, 120, 240, 240, 240] as const;
const UTM_KEYS = ["source", "medium", "campaign", "content", "term"] as const;

export type CsaiWebhookEventType =
  | "order.created"
  | "abandoned.captured"
  | "payment.received"
  | "shipment.status_updated"
  | "order.cancelled"
  | "order.cs_closing_changed";

export type CsaiWebhookConfig = {
  url: string;
  secret: string;
  abandonedGraceMinutes: number;
};

export function normalizeAbandonedGraceMinutes(value: unknown): number {
  const num = Number(value);
  if (!Number.isInteger(num)) return CSAI_ABANDONED_GRACE_DEFAULT;
  return Math.max(CSAI_ABANDONED_GRACE_MIN, Math.min(CSAI_ABANDONED_GRACE_MAX, num));
}

export function getCsaiWebhookConfig(
  settings: Record<string, unknown>,
): CsaiWebhookConfig | null {
  const urlCheck = validateWebhookEndpointUrl(settings.webhook_url);
  const secret =
    typeof settings.webhook_secret === "string" ? settings.webhook_secret.trim() : "";
  if (!urlCheck.ok || secret.length < 16) return null;
  return {
    url: urlCheck.url,
    secret,
    abandonedGraceMinutes: normalizeAbandonedGraceMinutes(
      settings.abandoned_grace_minutes,
    ),
  };
}

/** Reads at most `maxBytes` from a response stream, then cancels it to prevent OOM/socket leaks. */
async function readBoundedErrorBody(response: Response, maxBytes = MAX_ERROR_BODY_BYTES): Promise<string> {
  try {
    if (!response.body || typeof response.body.getReader !== "function") {
      return (await response.text().catch(() => "")).slice(0, 280);
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < maxBytes) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        const remaining = maxBytes - total;
        chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
        total += Math.min(value.byteLength, remaining);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged).slice(0, 280);
  } catch {
    return "";
  }
}

async function cancelResponseBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => {});
}

type FullOrderRow = {
  id: number;
  order_number: string;
  created_at: string;
  updated_at: string | null;
  confirmed_at: string | null;
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  address: string;
  postal_code: string | null;
  district: string;
  city: string;
  province: string;
  total_amount: number;
  shipping_cost: number;
  discount_amount: number | null;
  cod_service_fee: number | null;
  cod_service_fee_vat: number | null;
  payment_method: string;
  payment_status: string;
  shipping_status: string;
  stock_restored_at: string | null;
  courier_code: string | null;
  courier_service: string | null;
  cnote_no: string | null;
  provider_order_id: string | null;
  provider_status_text: string | null;
  provider_status_at: string | null;
  source_slug: string | null;
  source_host: string | null;
  ad_click_ids: string | null;
  assigned_whatsapp_id: number | null;
  assigned_cs_id: number | null;
  assigned_cs_name: string | null;
  assigned_whatsapp_phone: string | null;
  cs_assignment_overflow: number | null;
  cs_closing_status: string | null;
  cs_closed_at: string | null;
};

type OrderItemRow = {
  product: string | null;
  product_slug: string | null;
  variant: string | null;
  sku: string | null;
  quantity: number;
  unit_price: number;
  weight_grams: number | null;
};

type DeliveryRow = {
  id: number;
  unique_id: string;
  event_type: string;
  order_id: number;
  payload_json: string;
  status: string;
  attempts: number;
  next_retry_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  delivered_at: string | null;
  created_at: string;
};

async function loadOrderSnapshot(database: D1Database, orderId: number) {
  const order = await database
    .prepare(
      `SELECT id, order_number, created_at, updated_at, confirmed_at,
              customer_name, customer_phone, customer_email, address, postal_code,
              district, city, province, total_amount, shipping_cost, discount_amount,
              cod_service_fee, cod_service_fee_vat, payment_method, payment_status,
              shipping_status, stock_restored_at, courier_code, courier_service,
              cnote_no, provider_order_id, provider_status_text, provider_status_at,
              source_slug, source_host, ad_click_ids,
              assigned_whatsapp_id, assigned_cs_id, assigned_cs_name,
              assigned_whatsapp_phone, cs_assignment_overflow,
              cs_closing_status, cs_closed_at
         FROM orders
        WHERE id = ?
        LIMIT 1`,
    )
    .bind(orderId)
    .first<FullOrderRow>();
  if (!order) return null;
  const { results: items } = await database
    .prepare(
      `SELECT p.title AS product, p.slug AS product_slug, pv.title AS variant, pv.sku,
              oi.quantity, oi.unit_price, COALESCE(oi.weight_grams, pv.weight_grams) AS weight_grams
         FROM order_items oi
         LEFT JOIN product_variants pv ON pv.id = oi.variant_id
         LEFT JOIN products p ON p.id = pv.product_id
        WHERE oi.order_id = ?
        ORDER BY oi.id`,
    )
    .bind(orderId)
    .all<OrderItemRow>();
  return { order, items: items ?? [] };
}

function buildAttribution(order: FullOrderRow) {
  const clickIds = parseClickIds(order.ad_click_ids);
  const utm = Object.fromEntries(
    UTM_KEYS.map((key) => [key, clickIds[`utm_${key}`] ?? null]),
  );
  return {
    source_slug: order.source_slug ?? null,
    source_host: order.source_host ?? null,
    traffic_source: parseTrafficSource(order.ad_click_ids).type,
    utm,
  };
}

function buildCsAssignment(order: FullOrderRow) {
  return {
    whatsapp_id: order.assigned_whatsapp_id ?? null,
    cs_id: order.assigned_cs_id ?? null,
    cs_name: order.assigned_cs_name ?? null,
    assigned_whatsapp_phone: order.assigned_whatsapp_phone ?? null,
    overflow: Boolean(order.cs_assignment_overflow),
  };
}

function buildAmounts(order: FullOrderRow, items: readonly OrderItemRow[]) {
  const itemTotal = items.reduce(
    (sum, item) => sum + Number(item.quantity) * Number(item.unit_price),
    0,
  );
  return {
    items: itemTotal,
    discount: Number(order.discount_amount ?? 0),
    shipping: Number(order.shipping_cost ?? 0),
    cod_fee: Number(order.cod_service_fee ?? 0) + Number(order.cod_service_fee_vat ?? 0),
    total: Number(order.total_amount ?? 0),
  };
}

function buildCommonOrderEnvelope(
  event: CsaiWebhookEventType,
  uniqueId: string,
  order: FullOrderRow,
  items: readonly OrderItemRow[],
  occurredAt: string,
) {
  return {
    unique_id: uniqueId,
    event,
    occurred_at: occurredAt,
    order_id: order.id,
    order_number: order.order_number,
    created_at: order.created_at,
    customer: {
      name: order.customer_name,
      phone: order.customer_phone,
      email: order.customer_email ?? null,
      address: order.address,
      postal_code: order.postal_code ?? null,
      district: order.district,
      city: order.city,
      province: order.province,
    },
    items: items.map((item) => ({
      product: item.product ?? null,
      product_slug: item.product_slug ?? null,
      variant: item.variant ?? null,
      sku: item.sku ?? null,
      quantity: Number(item.quantity),
      unit_price: Number(item.unit_price),
      weight_grams: item.weight_grams == null ? null : Number(item.weight_grams),
    })),
    amounts: buildAmounts(order, items),
    payment: {
      method: order.payment_method,
      status: order.payment_status,
    },
    shipping: {
      status: order.shipping_status,
      courier: order.courier_code ?? null,
      service: order.courier_service ?? null,
      resi: order.cnote_no ?? null,
      provider_order_id: order.provider_order_id ?? null,
      provider_status: order.provider_status_text ?? null,
      provider_status_at: order.provider_status_at ?? null,
    },
    attribution: buildAttribution(order),
    cs_assignment: buildCsAssignment(order),
  };
}

async function enqueueDelivery(
  database: D1Database,
  uniqueId: string,
  eventType: CsaiWebhookEventType,
  orderId: number,
  payload: Record<string, unknown>,
  now: Date,
): Promise<boolean> {
  const nowIso = now.toISOString();
  // Lease for 60s so overlapping cron/manual retries do not race the inline push.
  const leaseUntil = new Date(now.getTime() + IN_FLIGHT_LEASE_MS).toISOString();
  const res = await database
    .prepare(
      `INSERT OR IGNORE INTO plugin_csai_webhook_deliveries
         (unique_id, event_type, order_id, payload_json, status, attempts, next_retry_at, created_at)
       VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`,
    )
    .bind(uniqueId, eventType, orderId, JSON.stringify(payload), leaseUntil, nowIso)
    .run();
  return Number(res.meta?.changes ?? 0) > 0;
}

async function isAbandonedLeadStillEligible(
  database: D1Database,
  orderId: number,
  windowStartIso: string,
): Promise<boolean> {
  const row = await database
    .prepare(
      `SELECT o.id
         FROM orders o
        WHERE o.id = ?
          AND o.shipping_status = 'abandoned'
          AND o.stock_restored_at IS NULL
          AND NOT EXISTS (
            SELECT 1
              FROM orders o2
             WHERE o2.customer_phone = o.customer_phone
               AND o2.shipping_status <> 'abandoned'
               AND o2.stock_restored_at IS NULL
               AND o2.created_at >= ?
          )
        LIMIT 1`,
    )
    .bind(orderId, windowStartIso)
    .first<{ id: number }>();
  return Boolean(row);
}

export async function deliverWebhookRow(
  database: D1Database,
  config: CsaiWebhookConfig,
  row: Pick<
    DeliveryRow,
    "id" | "unique_id" | "event_type" | "order_id" | "payload_json" | "attempts" | "created_at"
  >,
  now = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  // Defense-in-depth SSRF re-check right before every outbound fetch.
  const urlCheck = validateWebhookEndpointUrl(config.url);
  if (!urlCheck.ok) {
    await markAttemptFailed(database, row, null, urlCheck.error, now);
    return false;
  }

  // Re-verify abandoned leads before retrying `abandoned.captured` so converted
  // buyers never receive a stale abandoned follow-up event.
  if (row.event_type === "abandoned.captured") {
    const windowStart = new Date(
      now.getTime() - CSAI_WEBHOOK_RETRY_WINDOW_HOURS * 3_600_000,
    ).toISOString();
    const stillAbandoned = await isAbandonedLeadStillEligible(database, row.order_id, windowStart);
    if (!stillAbandoned) {
      await database
        .prepare(
          `UPDATE plugin_csai_webhook_deliveries
              SET status = 'failed',
                  payload_json = '{}',
                  next_retry_at = NULL,
                  last_error = 'Lead sudah dikonversi atau dibatalkan sebelum dikirim'
            WHERE id = ? AND status = 'pending'`,
        )
        .bind(row.id)
        .run();
      return false;
    }
  }

  const timestamp = String(Math.floor(now.getTime() / 1000));
  const rawBody = row.payload_json;
  const signature = await signCsaiWebhookBody(config.secret, timestamp, rawBody);

  try {
    const response = await fetcher(urlCheck.url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "x-adsbook-timestamp": timestamp,
        "x-adsbook-delivery-id": row.unique_id,
        "x-adsbook-event": row.event_type,
        "x-adsbook-signature": signature,
      },
      body: rawBody,
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });

    if (response.status >= 200 && response.status < 300) {
      await cancelResponseBody(response);
      // Scrub buyer PII from payload_json once terminal (`delivered`), guarded by status = 'pending'.
      await database
        .prepare(
          `UPDATE plugin_csai_webhook_deliveries
              SET status = 'delivered',
                  payload_json = '{}',
                  attempts = attempts + 1,
                  last_status_code = ?,
                  last_error = NULL,
                  next_retry_at = NULL,
                  delivered_at = ?
            WHERE id = ? AND status = 'pending'`,
        )
        .bind(response.status, now.toISOString(), row.id)
        .run();
      return true;
    }

    let detail: string;
    if (response.status >= 300 && response.status < 400) {
      await cancelResponseBody(response);
      detail = `HTTP ${response.status}: redirect ditolak demi keamanan SSRF`;
    } else {
      const snippet = await readBoundedErrorBody(response);
      detail = `HTTP ${response.status}: ${snippet}`;
    }
    await markAttemptFailed(database, row, response.status, detail, now);
    return false;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await markAttemptFailed(database, row, null, message.slice(0, 300), now);
    return false;
  }
}

async function markAttemptFailed(
  database: D1Database,
  row: Pick<DeliveryRow, "id" | "attempts" | "created_at">,
  statusCode: number | null,
  errorMessage: string,
  now: Date,
) {
  const nextAttempts = Number(row.attempts) + 1;
  const createdMs = Date.parse(row.created_at);
  const windowEndMs = Number.isFinite(createdMs)
    ? createdMs + CSAI_WEBHOOK_RETRY_WINDOW_HOURS * 3_600_000
    : now.getTime();
  const backoffMin =
    BACKOFF_MINUTES[Math.min(nextAttempts - 1, BACKOFF_MINUTES.length - 1)];
  const candidateRetryMs = now.getTime() + backoffMin * 60_000;
  const exhausted =
    nextAttempts >= CSAI_WEBHOOK_MAX_ATTEMPTS || candidateRetryMs >= windowEndMs;
  const nextRetryAt = exhausted ? null : new Date(candidateRetryMs).toISOString();

  // Guard with `AND status = 'pending'` so a slower failed attempt can NEVER clobber `delivered`.
  await database
    .prepare(
      `UPDATE plugin_csai_webhook_deliveries
          SET status = ?,
              payload_json = CASE WHEN ? = 'failed' THEN '{}' ELSE payload_json END,
              attempts = attempts + 1,
              next_retry_at = ?,
              last_status_code = ?,
              last_error = ?
        WHERE id = ? AND status = 'pending'`,
    )
    .bind(
      exhausted ? "failed" : "pending",
      exhausted ? "failed" : "pending",
      nextRetryAt,
      statusCode,
      errorMessage,
      row.id,
    )
    .run();
}

async function enqueueAndDeliverNow(
  database: D1Database,
  config: CsaiWebhookConfig,
  uniqueId: string,
  eventType: CsaiWebhookEventType,
  orderId: number,
  payload: Record<string, unknown>,
  now = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const inserted = await enqueueDelivery(
    database,
    uniqueId,
    eventType,
    orderId,
    payload,
    now,
  );
  if (!inserted) return false;
  const row = await database
    .prepare(
      `SELECT id, unique_id, event_type, order_id, payload_json, attempts, created_at
         FROM plugin_csai_webhook_deliveries
        WHERE unique_id = ?
        LIMIT 1`,
    )
    .bind(uniqueId)
    .first<
      Pick<
        DeliveryRow,
        "id" | "unique_id" | "event_type" | "order_id" | "payload_json" | "attempts" | "created_at"
      >
    >();
  if (!row) return false;
  return deliverWebhookRow(database, config, row, now, fetcher);
}

/** Immediate checkout hook: `order.created` (never emits for abandoned or void rows). */
export async function emitCsaiOrderCreated(
  database: D1Database,
  config: CsaiWebhookConfig,
  orderId: number,
  now = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const snapshot = await loadOrderSnapshot(database, orderId);
  if (!snapshot) return false;
  const { order, items } = snapshot;
  if (order.shipping_status === "abandoned" || order.stock_restored_at) return false;
  const uniqueId = `order.created:${order.id}`;
  const payload = buildCommonOrderEnvelope(
    "order.created",
    uniqueId,
    order,
    items,
    now.toISOString(),
  );
  return enqueueAndDeliverNow(
    database,
    config,
    uniqueId,
    "order.created",
    order.id,
    payload,
    now,
    fetcher,
  );
}

/** Immediate mutation hook for payment, shipment, cancellation, and CS closing changes. */
export async function emitCsaiOrderLifecycleEvent(
  database: D1Database,
  config: CsaiWebhookConfig,
  event:
    | { type: "payment.received"; orderId: number }
    | { type: "shipment.status_updated"; orderId: number; shippingStatus?: string; cnoteNo?: string | null }
    | { type: "order.cancelled"; orderId: number }
    | {
        type: "order.cs_closing_changed";
        orderId: number;
        changedBy: "operator" | "integration";
        previousStatus?: string | null;
      },
  now = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const snapshot = await loadOrderSnapshot(database, event.orderId);
  if (!snapshot) return false;
  const { order, items } = snapshot;
  if (order.shipping_status === "abandoned") return false;
  const nowIso = now.toISOString();

  if (event.type === "payment.received") {
    const uniqueId = `payment.received:${order.id}`;
    const payload = {
      ...buildCommonOrderEnvelope("payment.received", uniqueId, order, items, nowIso),
      confirmed_at: order.confirmed_at ?? nowIso,
    };
    return enqueueAndDeliverNow(database, config, uniqueId, "payment.received", order.id, payload, now, fetcher);
  }

  if (event.type === "order.cancelled") {
    const uniqueId = `order.cancelled:${order.id}`;
    const payload = {
      ...buildCommonOrderEnvelope("order.cancelled", uniqueId, order, items, nowIso),
      stock_restored_at: order.stock_restored_at ?? null,
    };
    return enqueueAndDeliverNow(database, config, uniqueId, "order.cancelled", order.id, payload, now, fetcher);
  }

  if (event.type === "shipment.status_updated") {
    const stateTag = `${event.shippingStatus ?? order.shipping_status}:${event.cnoteNo ?? order.cnote_no ?? ""}`;
    const uniqueId = `shipment.status_updated:${order.id}:${stateTag}:${crypto.randomUUID().slice(0, 8)}`;
    const payload = buildCommonOrderEnvelope(
      "shipment.status_updated",
      uniqueId,
      order,
      items,
      nowIso,
    );
    return enqueueAndDeliverNow(
      database,
      config,
      uniqueId,
      "shipment.status_updated",
      order.id,
      payload,
      now,
      fetcher,
    );
  }

  // order.cs_closing_changed — carries `changed_by` so Csai suppresses echoes of its own REQ-297 writes.
  const effectiveStatus = deriveEffectiveCsClosing({
    shippingStatus: order.shipping_status,
    paymentStatus: order.payment_status,
    stockRestoredAt: order.stock_restored_at,
    csClosingStatus: order.cs_closing_status,
  });
  const uniqueId = `order.cs_closing_changed:${order.id}:${crypto.randomUUID().slice(0, 12)}`;
  const payload = {
    ...buildCommonOrderEnvelope("order.cs_closing_changed", uniqueId, order, items, nowIso),
    changed_by: event.changedBy,
    previous_status: event.previousStatus ?? null,
    cs: {
      closing_status: effectiveStatus,
      raw_closing_status: order.cs_closing_status ?? null,
      closed_at: order.cs_closed_at ?? null,
      assigned_cs_name: order.assigned_cs_name ?? null,
      assigned_whatsapp_phone: order.assigned_whatsapp_phone ?? null,
      assignment_overflow: Boolean(order.cs_assignment_overflow),
    },
  };
  return enqueueAndDeliverNow(
    database,
    config,
    uniqueId,
    "order.cs_closing_changed",
    order.id,
    payload,
    now,
    fetcher,
  );
}

/**
 * Cron leg 1: expire stale pending rows, purge >14d terminal logs (ADR-035),
 * lease due retries against concurrent overlap, and deliver with backoff.
 */
export async function drainPendingCsaiDeliveries(
  database: D1Database,
  config: CsaiWebhookConfig,
  now = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<number> {
  const nowIso = now.toISOString();
  const windowStart = new Date(
    now.getTime() - CSAI_WEBHOOK_RETRY_WINDOW_HOURS * 3_600_000,
  ).toISOString();
  const retentionCutoff = new Date(
    now.getTime() - CSAI_WEBHOOK_LOG_RETENTION_DAYS * 24 * 3_600_000,
  ).toISOString();

  // Expire any pending deliveries older than 24h and scrub PII.
  await database
    .prepare(
      `UPDATE plugin_csai_webhook_deliveries
          SET status = 'failed',
              payload_json = '{}',
              next_retry_at = NULL,
              last_error = COALESCE(last_error, 'Melewati batas jendela retry 24 jam')
        WHERE status = 'pending'
          AND created_at < ?`,
    )
    .bind(windowStart)
    .run();

  // Prune terminal delivery log rows past 14-day retention window (ADR-035).
  await database
    .prepare(
      `DELETE FROM plugin_csai_webhook_deliveries
        WHERE status IN ('delivered', 'failed')
          AND created_at < ?`,
    )
    .bind(retentionCutoff)
    .run();

  const { results } = await database
    .prepare(
      `SELECT id, unique_id, event_type, order_id, payload_json, attempts, created_at
         FROM plugin_csai_webhook_deliveries
        WHERE status = 'pending'
          AND (next_retry_at IS NULL OR next_retry_at <= ?)
          AND created_at >= ?
        ORDER BY id ASC
        LIMIT ?`,
    )
    .bind(nowIso, windowStart, DRAIN_BATCH)
    .all<
      Pick<
        DeliveryRow,
        "id" | "unique_id" | "event_type" | "order_id" | "payload_json" | "attempts" | "created_at"
      >
    >();

  const leaseUntil = new Date(now.getTime() + IN_FLIGHT_LEASE_MS).toISOString();
  let delivered = 0;
  for (const row of results ?? []) {
    // Atomically lease the row so concurrent cron / manual retry runs cannot double-send.
    const claim = await database
      .prepare(
        `UPDATE plugin_csai_webhook_deliveries
            SET next_retry_at = ?
          WHERE id = ?
            AND status = 'pending'
            AND (next_retry_at IS NULL OR next_retry_at <= ?)`,
      )
      .bind(leaseUntil, row.id, nowIso)
      .run();
    if (Number(claim.meta?.changes ?? 0) < 1) continue;

    if (await deliverWebhookRow(database, config, row, now, fetcher)) {
      delivered += 1;
    }
  }
  return delivered;
}

/**
 * Cron leg 2: emit `abandoned.captured` ONLY after the configurable 15..30 minute
 * grace period while the row is STILL `shipping_status = 'abandoned'` and unconverted
 * (including excluding phones that already placed a real order inside the window).
 */
export async function drainCsaiAbandonedCaptures(
  database: D1Database,
  config: CsaiWebhookConfig,
  now = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<number> {
  const since = new Date(
    now.getTime() - CSAI_WEBHOOK_RETRY_WINDOW_HOURS * 3_600_000,
  ).toISOString();
  const until = new Date(
    now.getTime() - config.abandonedGraceMinutes * 60_000,
  ).toISOString();

  const { results } = await database
    .prepare(
      `SELECT o.id
         FROM orders o
        WHERE o.shipping_status = 'abandoned'
          AND o.stock_restored_at IS NULL
          AND o.created_at >= ?1
          AND o.created_at <= ?2
          AND NOT EXISTS (
            SELECT 1
              FROM plugin_csai_webhook_deliveries d
             WHERE d.order_id = o.id
               AND d.event_type IN ('abandoned.captured', 'order.created')
          )
          AND NOT EXISTS (
            SELECT 1
              FROM orders o2
             WHERE o2.customer_phone = o.customer_phone
               AND o2.shipping_status <> 'abandoned'
               AND o2.stock_restored_at IS NULL
               AND o2.created_at >= ?1
          )
        ORDER BY o.id ASC
        LIMIT ?3`,
    )
    .bind(since, until, DRAIN_BATCH)
    .all<{ id: number }>();

  let delivered = 0;
  for (const { id } of results ?? []) {
    const snapshot = await loadOrderSnapshot(database, id);
    if (!snapshot) continue;
    if (snapshot.order.shipping_status !== "abandoned" || snapshot.order.stock_restored_at) {
      continue;
    }
    const uniqueId = `abandoned.captured:${snapshot.order.id}`;
    const payload = buildCommonOrderEnvelope(
      "abandoned.captured",
      uniqueId,
      snapshot.order,
      snapshot.items,
      now.toISOString(),
    );
    if (
      await enqueueAndDeliverNow(
        database,
        config,
        uniqueId,
        "abandoned.captured",
        snapshot.order.id,
        payload,
        now,
        fetcher,
      )
    ) {
      delivered += 1;
    }
  }
  return delivered;
}

/** Sends a signed `webhook.ping` verification payload without creating any order row. */
export async function testCsaiWebhookConnection(
  config: CsaiWebhookConfig,
  fetcher: typeof fetch = fetch,
): Promise<{ ok: boolean; statusCode: number | null; message: string }> {
  const urlCheck = validateWebhookEndpointUrl(config.url);
  if (!urlCheck.ok) {
    return { ok: false, statusCode: null, message: urlCheck.error };
  }
  const now = new Date();
  const timestamp = String(Math.floor(now.getTime() / 1000));
  const deliveryId = `webhook.ping:${crypto.randomUUID()}`;
  const rawBody = JSON.stringify({
    unique_id: deliveryId,
    event: "webhook.ping",
    occurred_at: now.toISOString(),
  });
  const signature = await signCsaiWebhookBody(config.secret, timestamp, rawBody);
  try {
    const response = await fetcher(urlCheck.url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "x-adsbook-timestamp": timestamp,
        "x-adsbook-delivery-id": deliveryId,
        "x-adsbook-event": "webhook.ping",
        "x-adsbook-signature": signature,
      },
      body: rawBody,
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    await cancelResponseBody(response);
    if (response.status >= 200 && response.status < 300) {
      return {
        ok: true,
        statusCode: response.status,
        message: `Terhubung: endpoint merespons HTTP ${response.status}.`,
      };
    }
    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        statusCode: response.status,
        message: `Endpoint membalas redirect HTTP ${response.status} (ditolak demi keamanan SSRF).`,
      };
    }
    return {
      ok: false,
      statusCode: response.status,
      message: `Endpoint membalas HTTP ${response.status}.`,
    };
  } catch (error) {
    return {
      ok: false,
      statusCode: null,
      message: `Endpoint tidak terjangkau: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function csaiWebhookStatus(
  database: D1Database,
  settings: Record<string, unknown>,
  now = new Date(),
) {
  const config = getCsaiWebhookConfig(settings);
  const since = new Date(
    now.getTime() - CSAI_WEBHOOK_RETRY_WINDOW_HOURS * 3_600_000,
  ).toISOString();

  const summary = await database
    .prepare(
      `SELECT MAX(delivered_at) AS last_delivered_at,
              SUM(CASE WHEN status = 'delivered' AND created_at >= ?1 THEN 1 ELSE 0 END) AS delivered_24h,
              SUM(CASE WHEN status = 'pending' AND created_at >= ?1 THEN 1 ELSE 0 END) AS pending_24h,
              SUM(CASE WHEN status = 'failed' AND created_at >= ?1 THEN 1 ELSE 0 END) AS failed_24h
         FROM plugin_csai_webhook_deliveries`,
    )
    .bind(since)
    .first<{
      last_delivered_at: string | null;
      delivered_24h: number | null;
      pending_24h: number | null;
      failed_24h: number | null;
    }>();

  const recent = await database
    .prepare(
      `SELECT id, unique_id, event_type, order_id, status, attempts,
              last_status_code, last_error, next_retry_at, delivered_at, created_at
         FROM plugin_csai_webhook_deliveries
        ORDER BY id DESC
        LIMIT 20`,
    )
    .all<Omit<DeliveryRow, "payload_json">>();

  return {
    configured: Boolean(config),
    webhook_url_masked: config ? maskCsaiWebhookUrl(config.url) : "",
    abandoned_grace_minutes: normalizeAbandonedGraceMinutes(
      settings.abandoned_grace_minutes,
    ),
    summary: {
      last_delivered_at: summary?.last_delivered_at ?? null,
      delivered_24h: Number(summary?.delivered_24h ?? 0),
      pending_24h: Number(summary?.pending_24h ?? 0),
      failed_24h: Number(summary?.failed_24h ?? 0),
    },
    recent_deliveries: recent.results ?? [],
  };
}
