import { META_CAPI_TIMEOUT_MS, META_GRAPH_API_VERSION } from "./meta-capi.ts";

/**
 * What Meta itself received on the store's pixel, beside what this store sent.
 *
 * The outbox proves delivery from *this* store. It cannot see a second sender
 * on the same pixel — another site, a hosted order form, a partner integration
 * — whose events Meta optimises on all the same. On petanisejahtera.com
 * (2026-12-02) Meta held 5,743 server Purchases against 489 sent by the store
 * over the matching window (see `STORE_SENT_WINDOW_DAYS`), while Purchase
 * Event Match Quality had fallen from 7.0 to 6.1. This proves a material
 * dataset mismatch; it does not, by itself, identify the other sender or prove
 * that Ads Manager ROAS is inflated. Nothing in the admin showed it for three
 * weeks, because nothing compared the two counts.
 *
 * Read with the store's own CAPI token through Meta's Dataset Quality API
 * (`read_ads_dataset_quality`, which an Events Manager–generated token
 * carries). The token is sent to Meta only, never returned, and scrubbed from
 * every error message this module produces.
 */

/** Events this store sends from the server; Meta's automatic browser events have no server twin. */
export const STORE_SERVER_EVENTS = [
  "Purchase",
  "InitiateCheckout",
  "AddToCart",
  "ViewContent",
  "PageView",
] as const;

/**
 * The store window that matches Meta's `event_delay.total_events`, measured,
 * not read from the docs. Meta documents that field as the last seven days,
 * but on beranda-tani (2026-12-02, read twice) the three events that no other
 * source sends matched the store's 14-day count and not its 7- or 30-day one:
 *
 *   InitiateCheckout  Meta 604     store 7d 319     14d 606     30d 1,154
 *   AddToCart         Meta 909     store 7d 508     14d 935     30d 1,836
 *   ViewContent       Meta 20,905  store 7d 12,172  14d 20,871  30d 37,664
 *
 * 1.12.1 followed the docs (7) and flagged every event; this is that fix.
 * `meta-dataset-quality.test.ts` replays those counts and fails on 7 and 30.
 * Unrelated to how long leads or the outbox are kept.
 *
 * A large mismatch remains a diagnostic, not proof of the sender's identity:
 * Meta's aggregate may include another integration, a shared pixel, duplicate
 * delivery or a counting difference. The owner confirms the source in Events
 * Manager.
 */
export const STORE_SENT_WINDOW_DAYS = 14;

/** Meta's count must exceed this store's by half again, plus a floor, before it is a material mismatch. */
export const FOREIGN_RATIO = 1.5;
export const FOREIGN_FLOOR = 50;

export type MetaEventQuality = {
  eventName: string;
  /** Server events Meta received for this name (`event_delay.total_events`). */
  serverEvents: number | null;
  emq: number | null;
  /** Share of browser and server events carrying `event_id`, 0-100. */
  eventIdBrowser: number | null;
  eventIdServer: number | null;
  /** Meta's event coverage (browser events matched by a server copy), 0-100. */
  coverage: number | null;
  /** Additional conversions reported thanks to CAPI, percent. */
  acr: number | null;
  keys: Array<{ identifier: string; percentage: number }>;
  diagnostics: Array<{ name: string; percentage: number }>;
};

export type MetaDatasetQuality =
  | { ok: true; events: MetaEventQuality[] }
  | { ok: false; reason: string };

export type MetaEventComparison = MetaEventQuality & {
  sentByStore: number;
  /** Server events at Meta beyond what this store sent; never negative. */
  excess: number;
  /** A material count mismatch; not proof of the source's identity. */
  foreign: boolean;
};

export type MetaSignalVerdict =
  | "foreign-sender"
  | "dataset-matches"
  | "no-server-events";

const FIELDS =
  "web{event_name," +
  "event_match_quality{composite_score,match_key_feedback{identifier,coverage{percentage}},diagnostics{name,percentage}}," +
  "event_coverage{percentage}," +
  "dedupe_key_feedback{dedupe_key,browser_events_with_dedupe_key{percentage},server_events_with_dedupe_key{percentage}}," +
  "acr{percentage}," +
  "event_delay{total_events}}";

type Percentage = { percentage?: number } | undefined;
type RawEvent = {
  event_name?: string;
  event_match_quality?: {
    composite_score?: number;
    match_key_feedback?: Array<{ identifier?: string; coverage?: Percentage }>;
    diagnostics?: Array<{ name?: string; percentage?: number }>;
  };
  event_coverage?: Percentage;
  dedupe_key_feedback?: Array<{
    dedupe_key?: string;
    browser_events_with_dedupe_key?: Percentage;
    server_events_with_dedupe_key?: Percentage;
  }>;
  acr?: Percentage;
  event_delay?: { total_events?: number };
};

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function parseDatasetQuality(body: unknown): MetaEventQuality[] {
  const web = (body as { web?: unknown } | null)?.web;
  if (!Array.isArray(web)) return [];
  return (web as RawEvent[])
    .filter((event) => typeof event?.event_name === "string" && !event.event_name.startsWith("__"))
    .map((event) => {
      const eventId = event.dedupe_key_feedback?.find((entry) => entry.dedupe_key === "event_id");
      return {
        eventName: event.event_name as string,
        serverEvents: num(event.event_delay?.total_events),
        emq: num(event.event_match_quality?.composite_score),
        eventIdBrowser: num(eventId?.browser_events_with_dedupe_key?.percentage),
        eventIdServer: num(eventId?.server_events_with_dedupe_key?.percentage),
        coverage: num(event.event_coverage?.percentage),
        acr: num(event.acr?.percentage),
        keys: (event.event_match_quality?.match_key_feedback ?? []).flatMap((key) => {
          const percentage = num(key.coverage?.percentage);
          return key.identifier && percentage !== null ? [{ identifier: key.identifier, percentage }] : [];
        }),
        diagnostics: (event.event_match_quality?.diagnostics ?? []).flatMap((entry) => {
          const percentage = num(entry.percentage);
          return entry.name && percentage !== null ? [{ name: entry.name, percentage }] : [];
        }),
      };
    });
}

/** Ask Meta. Never throws; a refusal or an outage is `{ ok: false }` with a token-free reason. */
export async function fetchMetaDatasetQuality(
  pixelId: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MetaDatasetQuality> {
  const scrub = (text: string) => (accessToken ? text.split(accessToken).join("[token]") : text);
  try {
    const url = new URL(`https://graph.facebook.com/${META_GRAPH_API_VERSION}/dataset_quality`);
    url.searchParams.set("dataset_id", pixelId);
    url.searchParams.set("fields", FIELDS);
    url.searchParams.set("access_token", accessToken);
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(META_CAPI_TIMEOUT_MS) });
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    if (!response.ok) {
      return { ok: false, reason: scrub(body?.error?.message ?? `Meta HTTP ${response.status}`) };
    }
    if (body?.error || !Array.isArray((body as { web?: unknown } | null)?.web)) {
      return { ok: false, reason: "Respons Dataset Quality Meta tidak lengkap." };
    }
    return { ok: true, events: parseDatasetQuality(body) };
  } catch (error) {
    return { ok: false, reason: scrub(error instanceof Error ? error.message : "Meta tidak dapat dihubungi.") };
  }
}

/**
 * Server events this store delivered per name over `STORE_SENT_WINDOW_DAYS`,
 * the window measured to match Meta's `event_delay.total_events`. Null when the outbox cannot be
 * read: unknown, never zero.
 *
 * lazy: `created_at` is not indexed, so this scans the outbox, which the
 * 30-day retention bounds (81k rows on the busiest store). Upgrade path: an
 * index on `capi_event_outbox(created_at)` in a forward migration.
 */
export async function readStoreSentCounts(
  database: D1Database,
  now = Date.now(),
): Promise<Record<string, number> | null> {
  try {
    const since = new Date(now - STORE_SENT_WINDOW_DAYS * 86_400_000).toISOString();
    const { results } = await database
      .prepare(
        `SELECT event_name, COUNT(*) AS sent
           FROM capi_event_outbox
          WHERE status = 'sent' AND created_at >= ?
          GROUP BY event_name`,
      )
      .bind(since)
      .all<{ event_name: string; sent: number }>();
    return Object.fromEntries((results ?? []).map((row) => [row.event_name, Number(row.sent) || 0]));
  } catch (error) {
    console.error("meta-dataset-store-counts-unreadable", error);
    return null;
  }
}

export function compareWithStore(
  events: MetaEventQuality[],
  sent: Record<string, number>,
): MetaEventComparison[] {
  const order = new Map<string, number>(STORE_SERVER_EVENTS.map((name, index) => [name, index]));
  return events
    .filter((event) => order.has(event.eventName))
    .sort((a, b) => (order.get(a.eventName) ?? 0) - (order.get(b.eventName) ?? 0))
    .map((event) => {
      const sentByStore = sent[event.eventName] ?? 0;
      const atMeta = event.serverEvents ?? 0;
      return {
        ...event,
        sentByStore,
        excess: Math.max(0, atMeta - sentByStore),
        foreign: event.serverEvents !== null && atMeta > sentByStore * FOREIGN_RATIO + FOREIGN_FLOOR,
      };
    });
}

export function verdictOf(comparisons: MetaEventComparison[]): MetaSignalVerdict {
  if (comparisons.some((entry) => entry.foreign)) return "foreign-sender";
  if (!comparisons.some((entry) => (entry.serverEvents ?? 0) > 0)) return "no-server-events";
  return "dataset-matches";
}

export type MetaSignalReport =
  | { state: "not-configured" }
  | { state: "unavailable"; reason: string }
  | {
      state: "ok";
      verdict: MetaSignalVerdict;
      sentWindowDays: number;
      events: MetaEventComparison[];
    };

/** The full read: Meta and the outbox together. The token never appears in the result. */
export async function readMetaSignalReport(
  database: D1Database,
  config: { metaPixelId: string; metaCapiToken: string },
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<MetaSignalReport> {
  if (!config.metaPixelId || !config.metaCapiToken) return { state: "not-configured" };
  const [quality, sent] = await Promise.all([
    fetchMetaDatasetQuality(config.metaPixelId, config.metaCapiToken, fetchImpl),
    readStoreSentCounts(database, now),
  ]);
  if (!quality.ok) return { state: "unavailable", reason: quality.reason };
  if (!sent) return { state: "unavailable", reason: "Antrean CAPI toko tidak bisa dibaca." };
  const events = compareWithStore(quality.events, sent);
  return { state: "ok", verdict: verdictOf(events), sentWindowDays: STORE_SENT_WINDOW_DAYS, events };
}
