import { isVoidOrder, STOCK_RELEASED_SQL } from "./order-lifecycle.ts";

/**
 * Data Manager API. The Google Ads API's `UploadClickConversions` refuses every
 * integration that had not uploaded before 2026-06-15, which is every install.
 * https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest
 */
const DATA_MANAGER_INGEST_URL = "https://datamanager.googleapis.com/v1/events:ingest";
const PAID_STATUSES = ["paid", "settled", "success"] as const;
const MAX_RECONCILE_BATCH = 50;
const MAX_DRAIN_BATCH = 10;

/** Longest delay `decideGoogleRetry` can schedule. A pending row overdue by
 *  more than this is not waiting its turn — nothing is draining it. */
export const GOOGLE_ADS_MAX_BACKOFF_MS = 60 * 60_000;

export type GoogleAdsOutboxDepth = {
  pending: number;
  failed: number;
  /** Failed inside the alert window; see `CapiOutboxDepth.recentFailed`. */
  recentFailed?: number;
  overdue: number;
  oldestCreatedAt: string | null;
};

export type GoogleAdsOfflineConfig = {
  customerId: string;
  conversionActionId: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  loginCustomerId?: string;
  startAt: string;
};

export type GoogleClickConversion = {
  /** RFC 3339. Rows queued before 1.13.0 hold `YYYY-MM-DD HH:mm:ss+00:00`. */
  conversionDateTime: string;
  conversionValue: number;
  currencyCode: "IDR";
  orderId: string;
  gclid?: string;
  gbraid?: string;
  wbraid?: string;
};

type EligibleOrder = {
  id: number;
  order_number: string;
  payment_method: string;
  payment_status: string;
  shipping_status: string;
  stock_restored_at?: string | null;
  created_at: string;
  ad_click_ids: string | null;
  product_value: number;
};

type OutboxRow = {
  id: number;
  payload: string;
  attempts: number;
  max_attempts: number;
};

export type GoogleRetryDecision = {
  status: "sent" | "pending" | "failed";
  delayMs: number;
};

function digits(value: string | undefined): string {
  return String(value || "").replace(/\D/g, "");
}

export function readGoogleAdsOfflineConfig(
  env: SharedEnvVars,
): GoogleAdsOfflineConfig | null {
  const customerId = digits(env.GOOGLE_ADS_CUSTOMER_ID);
  const conversionActionId = digits(env.GOOGLE_ADS_OFFLINE_CONVERSION_ACTION_ID);
  const loginCustomerId = digits(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID) || undefined;
  const startAt = String(env.GOOGLE_ADS_OFFLINE_START_AT || "").trim();
  const required = {
    clientId: String(env.GOOGLE_ADS_CLIENT_ID || "").trim(),
    clientSecret: String(env.GOOGLE_ADS_CLIENT_SECRET || "").trim(),
    refreshToken: String(env.GOOGLE_ADS_REFRESH_TOKEN || "").trim(),
  };
  if (
    !/^\d{5,20}$/.test(customerId) ||
    !/^\d{1,20}$/.test(conversionActionId) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(startAt) ||
    Object.values(required).some((value) => !value)
  ) {
    return null;
  }
  return {
    customerId,
    conversionActionId,
    loginCustomerId,
    startAt,
    ...required,
  };
}

function readClickIds(raw: string | null): {
  gclid?: string;
  gbraid?: string;
  wbraid?: string;
} {
  try {
    const parsed = JSON.parse(raw || "{}") as Record<string, unknown>;
    const valid = (key: "gclid" | "gbraid" | "wbraid") => {
      const value = parsed[key];
      return typeof value === "string" && /^[A-Za-z0-9._-]{1,256}$/.test(value)
        ? value
        : undefined;
    };
    return { gclid: valid("gclid"), gbraid: valid("gbraid"), wbraid: valid("wbraid") };
  } catch {
    return {};
  }
}

export function buildGoogleClickConversion(
  order: EligibleOrder,
  observedAt: Date,
): { conversion: GoogleClickConversion; qualification: "online_paid" | "cod_delivered" } | null {
  // Paid and then cancelled is money to refund, not a conversion.
  if (isVoidOrder(order)) return null;
  const qualification = order.payment_method === "cod"
    ? order.shipping_status === "delivered" ? "cod_delivered" : null
    : PAID_STATUSES.includes(order.payment_status as (typeof PAID_STATUSES)[number])
      ? "online_paid"
      : null;
  if (!qualification || !order.order_number || !(order.product_value > 0)) return null;

  const clickIds = readClickIds(order.ad_click_ids);
  const clickIdentity = clickIds.gclid
    ? { gclid: clickIds.gclid }
    : clickIds.gbraid
      ? { gbraid: clickIds.gbraid }
      : clickIds.wbraid
        ? { wbraid: clickIds.wbraid }
        : null;
  if (!clickIdentity) return null;

  return {
    qualification,
    conversion: {
      conversionDateTime: observedAt.toISOString(),
      conversionValue: order.product_value,
      currencyCode: "IDR",
      orderId: order.order_number,
      ...clickIdentity,
    },
  };
}

export function decideGoogleRetry(
  success: boolean,
  statusCode: number | undefined,
  attempts: number,
  maxAttempts: number,
): GoogleRetryDecision {
  if (success) return { status: "sent", delayMs: 0 };
  const nextAttempt = attempts + 1;
  if (
    nextAttempt >= maxAttempts ||
    (statusCode !== undefined && statusCode >= 400 && statusCode < 500 && statusCode !== 429)
  ) {
    return { status: "failed", delayMs: 0 };
  }
  const delayMs = statusCode === 429
    ? 15 * 60_000
    : Math.min(2 ** nextAttempt, 60) * 60_000;
  return { status: "pending", delayMs };
}

/**
 * The Data Manager API fails fast: one bad field refuses the whole request with
 * HTTP 400 and a `BadRequest` naming the field. A violation under
 * `destinations` is the store's configuration (wrong customer id, wrong
 * conversion action), so it is true of every row and says nothing about this
 * one.
 */
export function readFieldViolations(error: unknown): { field: string; reason: string }[] {
  const details = (error as { details?: unknown } | null)?.details;
  if (!Array.isArray(details)) return [];
  return details.flatMap((detail) => {
    const violations = (detail as { fieldViolations?: unknown } | null)?.fieldViolations;
    if (!Array.isArray(violations)) return [];
    return violations.map((violation: { field?: unknown; reason?: unknown } | null) => ({
      field: String(violation?.field ?? ""),
      reason: String(violation?.reason ?? ""),
    }));
  });
}

/** Bounded like the Meta leg (audit M-5, L-11): the cron must not hang on Google. */
const GOOGLE_FETCH_TIMEOUT_MS = 10_000;

async function accessToken(config: GoogleAdsOfflineConfig): Promise<string> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(GOOGLE_FETCH_TIMEOUT_MS),
  });
  const body = await response.json().catch(() => null) as { access_token?: unknown; error_description?: unknown } | null;
  if (!response.ok || typeof body?.access_token !== "string") {
    throw new Error(typeof body?.error_description === "string" ? body.error_description : `Google OAuth HTTP ${response.status}`);
  }
  return body.access_token;
}

/**
 * `consent` is left out on purpose: the order does not record what the buyer
 * chose, and Google then applies the account's own default. For the same reason
 * no hashed phone or email is sent (TRACKING_SPECS §10).
 */
function toIngestRequest(conversion: GoogleClickConversion, config: GoogleAdsOfflineConfig) {
  const { gclid, gbraid, wbraid } = conversion;
  return {
    destinations: [{
      operatingAccount: { accountType: "GOOGLE_ADS", accountId: config.customerId },
      ...(config.loginCustomerId
        ? { loginAccount: { accountType: "GOOGLE_ADS", accountId: config.loginCustomerId } }
        : {}),
      productDestinationId: config.conversionActionId,
    }],
    events: [{
      transactionId: conversion.orderId,
      eventTimestamp: conversion.conversionDateTime.replace(" ", "T"),
      eventSource: "WEB",
      conversionValue: conversion.conversionValue,
      currency: conversion.currencyCode,
      adIdentifiers: { gclid, gbraid, wbraid },
    }],
  };
}

export type GoogleUploadOutcome = {
  success: boolean;
  statusCode?: number;
  reason?: string;
  /** The account or its configuration refused, not this conversion. */
  accountLevel?: boolean;
  requestId?: string;
};

export async function uploadGoogleClickConversion(
  conversion: GoogleClickConversion,
  config: GoogleAdsOfflineConfig,
  providedAccessToken?: string,
): Promise<GoogleUploadOutcome> {
  try {
    const token = providedAccessToken || await accessToken(config);
    const response = await fetch(DATA_MANAGER_INGEST_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(toIngestRequest(conversion, config)),
      signal: AbortSignal.timeout(GOOGLE_FETCH_TIMEOUT_MS),
    });
    const body = await response.json().catch(() => null) as {
      requestId?: unknown;
      error?: { message?: unknown; details?: unknown };
    } | null;
    if (response.ok) {
      return {
        success: true,
        statusCode: response.status,
        requestId: typeof body?.requestId === "string" ? body.requestId : undefined,
      };
    }
    const violations = readFieldViolations(body?.error);
    const message = typeof body?.error?.message === "string"
      ? body.error.message
      : `Google Data Manager HTTP ${response.status}`;
    return {
      success: false,
      statusCode: response.status,
      reason: [message, ...violations.map(({ field, reason }) => `${field}: ${reason}`)].join(" | "),
      accountLevel:
        response.status === 401 ||
        response.status === 403 ||
        violations.some(({ field }) => field.startsWith("destinations")),
    };
  } catch (error) {
    return { success: false, reason: error instanceof Error ? error.message : "Google Data Manager network error" };
  }
}

/**
 * A candidate must carry a Google click identifier.
 *
 * This is not an optimisation. The scan is `ORDER BY o.id LIMIT n` over orders
 * that have no outbox row yet, and an order this query returns but
 * `buildGoogleClickConversion` refuses writes nothing — so it is still
 * unqueued on the next pass, and still first in line. Fifty organic delivered
 * COD orders, which is a normal week for a COD store, therefore fill the
 * window permanently and no Google-clicked order behind them is ever uploaded
 * again.
 *
 * TRACKING_SPECS §10 already states the rule — "Only orders with a stored
 * `gclid`, `gbraid`, or `wbraid` are queued" — it just lived in the builder
 * alone. Applying it here makes the candidate set and the builder agree, which
 * is what stops the head of the queue from blocking it.
 *
 * `ad_click_ids` is written by `serializeClickIds`, i.e. `JSON.stringify` of
 * validated `[A-Za-z0-9._-]` values: no spaces, and no value can contain a
 * quoted key, so this text match cannot be tripped by a click id's contents.
 */
const CLICK_IDENTITY_PREDICATE = `(
  o.ad_click_ids LIKE '%"gclid":"%'
  OR o.ad_click_ids LIKE '%"gbraid":"%'
  OR o.ad_click_ids LIKE '%"wbraid":"%'
)`;

export async function reconcileGoogleAdsConversions(
  database: D1Database,
  config: GoogleAdsOfflineConfig,
  observedAt = new Date(),
): Promise<number> {
  const paid = PAID_STATUSES.map(() => "?").join(", ");
  const result = await database.prepare(
    `SELECT o.id, o.order_number, o.payment_method, o.payment_status,
       o.shipping_status, o.stock_restored_at, o.created_at, o.ad_click_ids,
       COALESCE((SELECT SUM(oi.unit_price * oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 0) AS product_value
     FROM orders o
     LEFT JOIN google_ads_conversion_outbox g ON g.order_id = o.id
     WHERE g.order_id IS NULL
       AND o.created_at >= ?
       AND o.stock_restored_at IS NULL
       AND NOT ${STOCK_RELEASED_SQL}
       AND ${CLICK_IDENTITY_PREDICATE}
       AND ((o.payment_method = 'cod' AND o.shipping_status = 'delivered')
         OR (o.payment_method <> 'cod' AND o.payment_status IN (${paid})))
     ORDER BY o.id
     LIMIT ?`,
  ).bind(config.startAt, ...PAID_STATUSES, MAX_RECONCILE_BATCH).all<EligibleOrder>();

  let queued = 0;
  const now = observedAt.toISOString();
  for (const order of result.results || []) {
    const built = buildGoogleClickConversion(order, observedAt);
    if (!built) continue;
    const inserted = await database.prepare(
      `INSERT OR IGNORE INTO google_ads_conversion_outbox
       (order_id, order_number, qualification, payload, status, next_retry_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
    ).bind(
      order.id,
      order.order_number,
      built.qualification,
      JSON.stringify(built.conversion),
      now,
      now,
      now,
    ).run();
    if (inserted.meta?.changes) queued += 1;
  }
  return queued;
}

export async function drainGoogleAdsConversionOutbox(
  database: D1Database,
  config: GoogleAdsOfflineConfig,
): Promise<number> {
  // An order can be cancelled or refunded while its row waits out a retry or a
  // stalled account. Dropped, not failed: nothing went wrong, and an order that
  // becomes valid again is simply discovered again.
  await database.prepare(
    `DELETE FROM google_ads_conversion_outbox
     WHERE status = 'pending' AND order_id IN (
       SELECT o.id FROM orders o
       WHERE o.stock_restored_at IS NOT NULL OR ${STOCK_RELEASED_SQL}
     )`,
  ).run();
  const rows = await database.prepare(
    `SELECT id, payload, attempts, max_attempts
     FROM google_ads_conversion_outbox
     WHERE status = 'pending' AND next_retry_at <= ?
     ORDER BY id LIMIT ?`,
  ).bind(new Date().toISOString(), MAX_DRAIN_BATCH).all<OutboxRow>();
  if (!rows.results?.length) return 0;
  let sent = 0;
  let token: string;
  try {
    token = await accessToken(config);
  } catch {
    // One credential outage affects the whole batch. Leave rows pending rather
    // than spending every conversion's retry budget on the same shared failure.
    return 0;
  }
  for (const row of rows.results || []) {
    let conversion: GoogleClickConversion;
    try {
      conversion = JSON.parse(row.payload) as GoogleClickConversion;
    } catch {
      await database.prepare(
        `UPDATE google_ads_conversion_outbox SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`,
      ).bind("payload tidak dapat dibaca", new Date().toISOString(), row.id).run();
      continue;
    }
    const outcome = await uploadGoogleClickConversion(conversion, config, token);
    // The account's answer, not this row's: a revoked permission, a token
    // without the `datamanager` scope, a wrong conversion action. Terminating
    // per row spent ten conversions an hour on one shared fault with no requeue
    // path. Leave them pending — the stalled queue raises the
    // google-ads-outbox alert — and stop the batch.
    if (outcome.accountLevel) {
      console.error("google-ads-offline-access-denied", {
        status: outcome.statusCode,
        reason: outcome.reason,
      });
      break;
    }
    // 200 means accepted for processing. Whether Google matched the click is
    // only in its diagnostics, looked up by this id.
    if (outcome.success) {
      console.info("google-ads-offline-ingested", { orderId: conversion.orderId, requestId: outcome.requestId });
    }
    const decision = decideGoogleRetry(outcome.success, outcome.statusCode, row.attempts, row.max_attempts);
    const now = Date.now();
    await database.prepare(
      `UPDATE google_ads_conversion_outbox
       SET status = ?, attempts = attempts + ?, last_error = ?, next_retry_at = ?, updated_at = ?
       WHERE id = ?`,
    ).bind(
      decision.status,
      decision.status === "sent" ? 0 : 1,
      decision.status === "sent" ? null : outcome.reason || "unknown",
      new Date(now + decision.delayMs).toISOString(),
      new Date(now).toISOString(),
      row.id,
    ).run();
    if (decision.status === "sent") sent += 1;
  }
  return sent;
}


/**
 * How much conversion signal Google is owed right now.
 *
 * The Google outbox had no health signal at all, which is precisely why a
 * head-of-line block in reconciliation stopped discovery entirely and nobody
 * saw it (`UNIMPLEMENTED_SPECS.md`, task A-227). Served by
 * `google_ads_conversion_outbox_due_idx (status, next_retry_at)`.
 *
 * Returns null when the table cannot be read, which the caller must report as
 * "unknown" rather than as a depth of zero.
 */
export async function readGoogleAdsOutboxDepth(
  database: D1Database,
  now = new Date(),
): Promise<GoogleAdsOutboxDepth | null> {
  try {
    const row = await database
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
           SUM(CASE WHEN status = 'failed' AND updated_at >= ? THEN 1 ELSE 0 END) AS recent_failed,
           SUM(CASE WHEN status = 'pending' AND next_retry_at <= ? THEN 1 ELSE 0 END) AS overdue,
           MIN(CASE WHEN status IN ('pending', 'failed') THEN created_at END) AS oldest_created_at
         FROM google_ads_conversion_outbox`,
      )
      .bind(new Date(now.getTime() - 24 * 60 * 60_000).toISOString(), now.toISOString())
      .first<{
        pending: number | null;
        failed: number | null;
        recent_failed: number | null;
        overdue: number | null;
        oldest_created_at: string | null;
      }>();
    return {
      pending: Number(row?.pending ?? 0),
      failed: Number(row?.failed ?? 0),
      recentFailed: Number(row?.recent_failed ?? 0),
      overdue: Number(row?.overdue ?? 0),
      oldestCreatedAt: row?.oldest_created_at ?? null,
    };
  } catch (error) {
    console.error("google-ads-outbox-health-unreadable", error);
    return null;
  }
}

/**
 * Settled and terminal rows older than 30 days, the same retention the Meta
 * outbox keeps. The Google queue had none, so every delivered conversion stayed
 * forever and every health read scanned all of them.
 */
export async function purgeExpiredGoogleAdsConversions(database: D1Database, now = new Date()) {
  const result = await database
    .prepare(
      `DELETE FROM google_ads_conversion_outbox
        WHERE status IN ('sent', 'failed')
          AND unixepoch(updated_at) < unixepoch(?, '-30 days')`,
    )
    .bind(now.toISOString())
    .run();
  return result.meta.changes;
}
