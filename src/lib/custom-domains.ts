/**
 * Anti-Spy custom domains inside single-install D1 (PRD A48, REQ-288..REQ-290, ADR-038).
 *
 * Structural guarantees:
 * 1. Zero D1 reads on the primary canonical host, localhost, bare IP, or
 *    `*.workers.dev` (`isCanonicalOrLocalHost` short-circuits in memory).
 * 2. Strict allowlist routing on `lp_only` hosts (`evaluateLpOnlyAccess`) —
 *    every new route added to the CMS later is denied by default on ad domains.
 * 3. Buyer CRM links (`order_details_link`, `epayment_link`) only use
 *    `orders.source_host` when it matches an active `custom_domains` row.
 */

export const CUSTOM_DOMAIN_MODES = ["lp_only", "full_store"] as const;
export type CustomDomainMode = (typeof CUSTOM_DOMAIN_MODES)[number];
export const CUSTOM_DOMAINS_MAX = 50;

export type CustomDomainRecord = {
  id: number;
  hostname: string;
  mode: CustomDomainMode;
  root_landing_page_id: string | null;
  root_landing_page_slug: string | null;
  is_active: boolean;
  landing_page_count: number;
  created_at: string;
  updated_at: string;
};

export type ResolvedCustomDomain = {
  id: number;
  hostname: string;
  mode: CustomDomainMode;
  rootLandingPageId: string | null;
  rootLandingPageSlug: string | null;
  allowedSlugs: ReadonlySet<string>;
  allowedProductIds: ReadonlySet<string>;
};

export type CustomDomainLookupResult =
  | { status: "active"; domain: ResolvedCustomDomain }
  | { status: "inactive" }
  | { status: "not-found" }
  | { status: "error" };

export class CustomDomainError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "CustomDomainError";
    this.status = status;
  }
}

export const INTERNAL_LP_ROOT_HEADER = "x-adsbook-lp-root";
// Lazily generated inside a request handler — Cloudflare Workers forbids
// calling `crypto.randomUUID()` in module global scope.
let internalLpRootToken: string | null = null;

function getInternalLpRootToken(): string {
  if (!internalLpRootToken) {
    internalLpRootToken =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : "internal-lp-root";
  }
  return internalLpRootToken;
}

/** Tags an internal root-LP rewrite with a per-isolate secret so clients cannot spoof it. */
export function stampInternalLpRootHeader(headers: Headers): void {
  headers.set(INTERNAL_LP_ROOT_HEADER, getInternalLpRootToken());
}

/** True only when the request was rewritten internally by our middleware. */
export function isInternalLpRootRequest(request: Request): boolean {
  return internalLpRootToken !== null && request.headers.get(INTERNAL_LP_ROOT_HEADER) === internalLpRootToken;
}

const DOMAIN_CACHE_TTL_MS = 30_000;
const domainCache = new Map<
  string,
  {
    expiresAt: number;
    value: Exclude<CustomDomainLookupResult, { status: "error" }>;
  }
>();
let activeHostsCache: { expiresAt: number; hosts: ReadonlySet<string> } | null = null;

export function invalidateCustomDomainCache(): void {
  domainCache.clear();
  activeHostsCache = null;
}

const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * Normalizes a merchant-supplied domain name (e.g. `https://Promo.Shop/` ->
 * `promo.shop`). Refuses localhost, bare IPs, `*.workers.dev`, and invalid
 * hostnames.
 */
export function normalizeCustomHostname(input: unknown): string | null {
  const raw = String(input ?? "").trim().toLowerCase();
  if (!raw) return null;
  let candidate = raw;
  if (candidate.includes("://")) {
    try {
      candidate = new URL(candidate).hostname.toLowerCase();
    } catch {
      return null;
    }
  } else {
    candidate = candidate.split("/")[0].replace(/:\d+$/, "");
  }
  candidate = candidate.replace(/\.+$/, "");
  if (!candidate || candidate.length > 253) return null;
  if (candidate === "localhost" || candidate.endsWith(".localhost")) return null;
  if (candidate.endsWith(".workers.dev") || IPV4_PATTERN.test(candidate)) return null;
  if (!DOMAIN_PATTERN.test(candidate)) return null;
  return candidate;
}

/**
 * Pure 0ms short-circuit for middleware (ADR-038): returns true when the
 * incoming request host is the store's primary canonical host, localhost, a
 * bare IP, or a `*.workers.dev` address — skipping any `custom_domains` D1
 * lookup completely.
 */
export function isCanonicalOrLocalHost(
  hostname: string,
  primarySiteUrl?: string | null,
): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host.startsWith("[") ||
    host.endsWith(".workers.dev") ||
    IPV4_PATTERN.test(host)
  ) {
    return true;
  }
  if (primarySiteUrl && primarySiteUrl !== "https://example.com") {
    try {
      const canonical = new URL(primarySiteUrl).hostname.toLowerCase().replace(/\.+$/, "");
      if (host === canonical || host === `www.${canonical}`) return true;
    } catch {}
  }
  return false;
}

const LP_ONLY_EXACT_ALLOWLIST = new Set([
  "/full-form",
  "/full-form/",
  "/payment",
  "/payment/",
  "/thanks",
  "/thanks/",
  "/favicon.ico",
  "/favicon.png",
  "/favicon-192.png",
  "/api/submit-order",
  "/api/submit-middle-order",
  "/api/shipping-options",
  "/api/locations",
  "/api/payment-methods",
  "/api/form-config",
  "/api/record-abandoned-order",
  "/api/meta-event",
  "/api/order-status",
  "/api/geo-province",
  "/api/embed-config",
]);

const LP_ONLY_PREFIX_ALLOWLIST = [
  "/_astro/",
  "/assets/",
  "/media/",
  "/images/",
  "/data/",
  "/api/media/",
] as const;

export type LpOnlyDecision =
  | { action: "allow" }
  | { action: "rewrite-root"; slug: string }
  | { action: "deny" };

/**
 * Strict allowlist evaluator for `lp_only` Anti-Spy custom domains (REQ-289, ADR-038).
 * Any path not explicitly permitted (including `/hello`, `/admin/*`, `/produk`,
 * `/sitemap.xml`, `/robots.txt`, `/feed/*`, `/tentang`, `/kontak`, `/pengiriman`,
 * and any unassigned LP slug) returns `{ action: "deny" }`.
 */
export function evaluateLpOnlyAccess(
  pathname: string,
  allowedSlugs: ReadonlySet<string>,
  rootLandingPageSlug: string | null,
): LpOnlyDecision {
  if (pathname === "/" || pathname === "") {
    return rootLandingPageSlug
      ? { action: "rewrite-root", slug: rootLandingPageSlug }
      : { action: "deny" };
  }
  if (LP_ONLY_EXACT_ALLOWLIST.has(pathname)) {
    return { action: "allow" };
  }
  for (const prefix of LP_ONLY_PREFIX_ALLOWLIST) {
    if (pathname.startsWith(prefix)) {
      return { action: "allow" };
    }
  }
  // Single-segment LP slug: `/<slug>` or `/<slug>/`
  const trimmed = pathname.replace(/^\/|\/$/g, "");
  if (trimmed && !trimmed.includes("/") && allowedSlugs.has(trimmed)) {
    return { action: "allow" };
  }
  return { action: "deny" };
}

/**
 * Resolves the buyer link origin for admin CRM messages (`order_details_link`,
 * `epayment_link`, REQ-290 / H2): uses `orders.source_host` ONLY when it
 * matches an active `custom_domains` row, otherwise falls back to the store's
 * configured `siteUrl`. Untrusted hosts are never echoed into links.
 */
export function resolveBuyerLinkOriginForOrder(
  siteUrl: string | undefined,
  requestOrigin: string,
  sourceHost: string | null | undefined,
  activeCustomHosts: ReadonlySet<string>,
): string {
  const normalized = sourceHost?.trim().toLowerCase() ?? "";
  if (normalized && activeCustomHosts.has(normalized)) {
    return `https://${normalized}`;
  }
  return siteUrl && siteUrl !== "https://example.com" ? siteUrl : requestOrigin;
}

/**
 * Looks up a custom domain by hostname, distinguishing active, inactive,
 * not-found, and transient DB errors so `middleware.ts` fails CLOSED when an
 * Anti-Spy domain is deactivated (`is_active = 0`) or D1 errors out (B2).
 */
export async function lookupCustomDomainByHost(
  database: D1Database,
  rawHostname: string,
  nowMs = Date.now(),
): Promise<CustomDomainLookupResult> {
  const hostname = rawHostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!hostname) return { status: "not-found" };
  const cached = domainCache.get(hostname);
  if (cached && cached.expiresAt > nowMs) return cached.value;

  try {
    const domain = await database
      .prepare(
        `SELECT cd.id, cd.hostname, cd.mode, cd.is_active, cd.root_landing_page_id,
                rlp.slug AS root_slug, rlp.product_id AS root_product_id, rlp.is_active AS root_active
           FROM custom_domains cd
           LEFT JOIN landing_pages rlp ON rlp.id = cd.root_landing_page_id
          WHERE cd.hostname = ?
          LIMIT 1`,
      )
      .bind(hostname)
      .first<{
        id: number;
        hostname: string;
        mode: string;
        is_active: number;
        root_landing_page_id: string | null;
        root_slug: string | null;
        root_product_id: string | null;
        root_active: number | null;
      }>();

    if (!domain || !Number.isInteger(Number(domain.id)) || Number(domain.id) <= 0) {
      const result: CustomDomainLookupResult = { status: "not-found" };
      domainCache.set(hostname, { expiresAt: nowMs + DOMAIN_CACHE_TTL_MS, value: result });
      return result;
    }

    if (Number(domain.is_active) !== 1) {
      const result: CustomDomainLookupResult = { status: "inactive" };
      domainCache.set(hostname, { expiresAt: nowMs + DOMAIN_CACHE_TTL_MS, value: result });
      return result;
    }

    const slugsResult = await database
      .prepare(
        `SELECT slug, product_id
           FROM landing_pages
          WHERE custom_domain_id = ? AND is_active = 1`,
      )
      .bind(domain.id)
      .all<{ slug: string; product_id: string | null }>();

    const allowedSlugs = new Set<string>();
    const allowedProductIds = new Set<string>();
    for (const row of slugsResult.results ?? []) {
      if (row.slug) allowedSlugs.add(String(row.slug));
      if (row.product_id) allowedProductIds.add(String(row.product_id));
    }
    const rootSlug =
      domain.root_slug && Number(domain.root_active) === 1 ? String(domain.root_slug) : null;
    if (rootSlug) {
      allowedSlugs.add(rootSlug);
      if (domain.root_product_id) allowedProductIds.add(String(domain.root_product_id));
    }

    const resolved: ResolvedCustomDomain = {
      id: Number(domain.id),
      hostname: String(domain.hostname),
      mode: domain.mode === "full_store" ? "full_store" : "lp_only",
      rootLandingPageId: domain.root_landing_page_id ?? null,
      rootLandingPageSlug: rootSlug,
      allowedSlugs,
      allowedProductIds,
    };
    const result: CustomDomainLookupResult = { status: "active", domain: resolved };
    domainCache.set(hostname, { expiresAt: nowMs + DOMAIN_CACHE_TTL_MS, value: result });
    return result;
  } catch (error) {
    console.error("custom-domain-lookup-failed", error instanceof Error ? error.name : "unknown");
    return { status: "error" };
  }
}

/**
 * Convenience wrapper returning the resolved active custom domain or `null`.
 */
export async function findActiveCustomDomainByHost(
  database: D1Database,
  rawHostname: string,
  nowMs = Date.now(),
): Promise<ResolvedCustomDomain | null> {
  const result = await lookupCustomDomainByHost(database, rawHostname, nowMs);
  return result.status === "active" ? result.domain : null;
}

export async function listActiveCustomDomainHosts(
  database: D1Database,
  nowMs = Date.now(),
): Promise<ReadonlySet<string>> {
  if (activeHostsCache && activeHostsCache.expiresAt > nowMs) {
    return activeHostsCache.hosts;
  }
  try {
    const result = await database
      .prepare("SELECT hostname FROM custom_domains WHERE is_active = 1")
      .all<{ hostname: string }>();
    const hosts = new Set<string>(
      (result.results ?? []).map((row) => String(row.hostname).toLowerCase()),
    );
    activeHostsCache = { expiresAt: nowMs + DOMAIN_CACHE_TTL_MS, hosts };
    return hosts;
  } catch {
    return new Set<string>();
  }
}

function isUniqueViolation(error: unknown): boolean {
  return /UNIQUE constraint failed/i.test(String((error as Error)?.message ?? error));
}

function cleanMode(input: unknown, fallback: CustomDomainMode = "lp_only"): CustomDomainMode {
  if (input === undefined || input === null || input === "") return fallback;
  const val = String(input).trim().toLowerCase();
  if (val === "lp_only" || val === "full_store") return val;
  throw new CustomDomainError("Mode domain harus lp_only atau full_store.", 422);
}

async function validateRootLandingPageId(
  database: D1Database,
  input: unknown,
): Promise<string | null> {
  if (input === undefined || input === null || input === "" || input === "none") return null;
  const id = String(input).trim();
  const row = await database
    .prepare("SELECT id FROM landing_pages WHERE id = ? LIMIT 1")
    .bind(id)
    .first<{ id: string }>();
  if (!row) throw new CustomDomainError("Landing page root tidak ditemukan.", 422);
  return row.id;
}

export async function listCustomDomains(database: D1Database): Promise<CustomDomainRecord[]> {
  const result = await database
    .prepare(
      `SELECT cd.id, cd.hostname, cd.mode, cd.root_landing_page_id, cd.is_active,
              cd.created_at, cd.updated_at,
              rlp.slug AS root_landing_page_slug,
              (SELECT COUNT(*) FROM landing_pages lp WHERE lp.custom_domain_id = cd.id) AS landing_page_count
         FROM custom_domains cd
         LEFT JOIN landing_pages rlp ON rlp.id = cd.root_landing_page_id
        ORDER BY cd.id ASC`,
    )
    .all<{
      id: number;
      hostname: string;
      mode: string;
      root_landing_page_id: string | null;
      root_landing_page_slug: string | null;
      is_active: number;
      landing_page_count: number;
      created_at: string;
      updated_at: string;
    }>();
  return (result.results ?? []).map((row) => ({
    id: Number(row.id),
    hostname: String(row.hostname),
    mode: row.mode === "full_store" ? "full_store" : "lp_only",
    root_landing_page_id: row.root_landing_page_id ?? null,
    root_landing_page_slug: row.root_landing_page_slug ?? null,
    is_active: Number(row.is_active) === 1,
    landing_page_count: Number(row.landing_page_count) || 0,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  }));
}

export async function createCustomDomain(
  database: D1Database,
  input: {
    hostname?: unknown;
    mode?: unknown;
    root_landing_page_id?: unknown;
    is_active?: unknown;
  },
  now: Date = new Date(),
): Promise<void> {
  const hostname = normalizeCustomHostname(input.hostname);
  if (!hostname) {
    throw new CustomDomainError(
      "Nama domain tidak valid. Masukkan domain seperti promo-produk.com (tanpa https:// atau path).",
      422,
    );
  }
  const mode = cleanMode(input.mode, "lp_only");
  const rootId = await validateRootLandingPageId(database, input.root_landing_page_id);
  const active = input.is_active === false ? 0 : 1;
  const ts = now.toISOString();
  let result: D1Result;
  try {
    result = await database
      .prepare(
        `INSERT INTO custom_domains (hostname, mode, root_landing_page_id, is_active, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?
          WHERE (SELECT COUNT(*) FROM custom_domains) < ?`,
      )
      .bind(hostname, mode, rootId, active, ts, ts, CUSTOM_DOMAINS_MAX)
      .run();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CustomDomainError("Domain ini sudah terdaftar.", 409);
    }
    throw error;
  }
  if (!result.meta?.changes) {
    throw new CustomDomainError(`Maksimal ${CUSTOM_DOMAINS_MAX} custom domain.`, 409);
  }
  invalidateCustomDomainCache();
}

export async function updateCustomDomain(
  database: D1Database,
  id: number,
  input: {
    hostname?: unknown;
    mode?: unknown;
    root_landing_page_id?: unknown;
    is_active?: unknown;
  },
  now: Date = new Date(),
): Promise<void> {
  if (!Number.isInteger(id) || id < 1) {
    throw new CustomDomainError("ID domain tidak valid.", 422);
  }
  const existing = await database
    .prepare("SELECT id, hostname, mode, root_landing_page_id, is_active FROM custom_domains WHERE id = ?")
    .bind(id)
    .first<{
      id: number;
      hostname: string;
      mode: string;
      root_landing_page_id: string | null;
      is_active: number;
    }>();
  if (!existing) throw new CustomDomainError("Domain tidak ditemukan.", 404);

  const hostname =
    input.hostname === undefined
      ? existing.hostname
      : (() => {
          const parsed = normalizeCustomHostname(input.hostname);
          if (!parsed) throw new CustomDomainError("Nama domain tidak valid.", 422);
          return parsed;
        })();
  const mode =
    input.mode === undefined
      ? existing.mode === "full_store"
        ? "full_store"
        : "lp_only"
      : cleanMode(input.mode);
  const rootId =
    input.root_landing_page_id === undefined
      ? existing.root_landing_page_id
      : await validateRootLandingPageId(database, input.root_landing_page_id);
  const active =
    input.is_active === undefined ? Number(existing.is_active) === 1 : input.is_active === true;

  try {
    await database
      .prepare(
        `UPDATE custom_domains
            SET hostname = ?, mode = ?, root_landing_page_id = ?, is_active = ?, updated_at = ?
          WHERE id = ?`,
      )
      .bind(hostname, mode, rootId, active ? 1 : 0, now.toISOString(), id)
      .run();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CustomDomainError("Domain ini sudah terdaftar.", 409);
    }
    throw error;
  }
  invalidateCustomDomainCache();
}

export async function deleteCustomDomain(database: D1Database, id: number): Promise<void> {
  if (!Number.isInteger(id) || id < 1) {
    throw new CustomDomainError("ID domain tidak valid.", 422);
  }
  const result = await database
    .prepare("DELETE FROM custom_domains WHERE id = ?")
    .bind(id)
    .run();
  if (!result.meta?.changes) {
    throw new CustomDomainError("Domain tidak ditemukan.", 404);
  }
  invalidateCustomDomainCache();
}
