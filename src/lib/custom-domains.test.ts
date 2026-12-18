import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { canAccessAdminRoute } from "./auth.ts";
import { edgeCacheRequest } from "./edge-cache.ts";
import {
  createCustomDomain,
  CustomDomainError,
  deleteCustomDomain,
  evaluateLpOnlyAccess,
  findActiveCustomDomainByHost,
  invalidateCustomDomainCache,
  isCanonicalOrLocalHost,
  listActiveCustomDomainHosts,
  listCustomDomains,
  normalizeCustomHostname,
  resolveBuyerLinkOriginForOrder,
  updateCustomDomain,
} from "./custom-domains.ts";

type SqlVal = null | number | string;

class TestStmt {
  readonly sqlite: DatabaseSync;
  readonly sql: string;
  readonly values: SqlVal[];
  constructor(sqlite: DatabaseSync, sql: string, values: SqlVal[] = []) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.values = values;
  }
  bind(...values: SqlVal[]) {
    return new TestStmt(this.sqlite, this.sql, values);
  }
  async first<T>() {
    return (this.sqlite.prepare(this.sql).get(...this.values) as T | undefined) ?? null;
  }
  async all<T>() {
    return {
      success: true,
      results: this.sqlite.prepare(this.sql).all(...this.values) as T[],
      meta: {},
    };
  }
  async run() {
    const info = this.sqlite.prepare(this.sql).run(...this.values);
    return { success: true, results: [], meta: { changes: Number(info.changes) } };
  }
}

function createMigratedDb() {
  const sqlite = new DatabaseSync(":memory:");
  const dir = new URL("../db/migrations/", import.meta.url);
  const files = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
  for (const file of files) {
    sqlite.exec(
      readFileSync(new URL(file, dir), "utf8").replace(/-->\s*statement-breakpoint/g, ""),
    );
  }
  const db = {
    prepare: (sql: string) => new TestStmt(sqlite, sql),
  } as unknown as D1Database;
  return { sqlite, db };
}

test("REQ-288: normalizeCustomHostname cleans valid hostnames and rejects local/IP/workers.dev", () => {
  assert.equal(normalizeCustomHostname("https://Promo-Otomotif.COM/path"), "promo-otomotif.com");
  assert.equal(normalizeCustomHostname("sub.promo.id:443"), "sub.promo.id");
  assert.equal(normalizeCustomHostname("promo.shop."), "promo.shop");
  assert.equal(normalizeCustomHostname("localhost"), null);
  assert.equal(normalizeCustomHostname("127.0.0.1"), null);
  assert.equal(normalizeCustomHostname("my-store.workers.dev"), null);
  assert.equal(normalizeCustomHostname("bad host"), null);
  assert.equal(normalizeCustomHostname("singlelabel"), null);
  assert.equal(normalizeCustomHostname(""), null);
});

test("ADR-038 rule 1: isCanonicalOrLocalHost short-circuits primary/local/workers.dev with zero D1 reads", () => {
  assert.equal(isCanonicalOrLocalHost("toko.test", "https://toko.test"), true);
  assert.equal(isCanonicalOrLocalHost("www.toko.test", "https://toko.test"), true);
  assert.equal(isCanonicalOrLocalHost("localhost", "https://toko.test"), true);
  assert.equal(isCanonicalOrLocalHost("192.0.2.1", "https://toko.test"), true);
  assert.equal(isCanonicalOrLocalHost("my-store.account.workers.dev", "https://toko.test"), true);
  assert.equal(isCanonicalOrLocalHost("promo-otomotif.com", "https://toko.test"), false);
});

test("REQ-289 & ADR-038 rule 2: lp_only allowlist denies catalog/admin/sitemap/robots/other slugs and allows assigned LP + checkout", () => {
  const allowed = new Set(["car-phone-holder-360"]);

  // Denied routes without root LP
  for (const denied of [
    "/",
    "/hello",
    "/admin",
    "/admin/orders",
    "/api/admin/orders",
    "/produk",
    "/produk/car-phone-holder-360",
    "/sitemap.xml",
    "/robots.txt",
    "/feed/meta-catalog.xml",
    "/feed/google-catalog.xml",
    "/tentang",
    "/kontak",
    "/pengiriman",
    "/other-winning-lp",
  ]) {
    assert.deepEqual(
      evaluateLpOnlyAccess(denied, allowed, null),
      { action: "deny" },
      `expected ${denied} to be denied on lp_only host`,
    );
  }

  // Allowed routes
  for (const permitted of [
    "/car-phone-holder-360",
    "/car-phone-holder-360/",
    "/payment",
    "/thanks",
    "/_astro/app.js",
    "/assets/uploads/hero.webp",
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
  ]) {
    assert.deepEqual(
      evaluateLpOnlyAccess(permitted, allowed, null),
      { action: "allow" },
      `expected ${permitted} to be allowed on lp_only host`,
    );
  }

  // Root LP configured -> `/` rewrites to that slug
  assert.deepEqual(evaluateLpOnlyAccess("/", allowed, "car-phone-holder-360"), {
    action: "rewrite-root",
    slug: "car-phone-holder-360",
  });
});

test("REQ-290 & H2: buyer CRM link origin uses orders.source_host ONLY when allowlisted as an active custom domain", () => {
  const activeHosts = new Set(["promo-otomotif.com"]);
  assert.equal(
    resolveBuyerLinkOriginForOrder("https://toko.test", "http://192.0.2.1:8787", "promo-otomotif.com", activeHosts),
    "https://promo-otomotif.com",
  );
  assert.equal(
    resolveBuyerLinkOriginForOrder("https://toko.test", "http://192.0.2.1:8787", "evil-spoof.test", activeHosts),
    "https://toko.test",
    "untrusted source_host must NEVER be echoed into buyer links",
  );
  assert.equal(
    resolveBuyerLinkOriginForOrder("https://toko.test", "http://192.0.2.1:8787", null, activeHosts),
    "https://toko.test",
  );
});

test("REQ-288 CRUD, LP binding lookup, cache invalidation, and RBAC gates", async () => {
  invalidateCustomDomainCache();
  const { sqlite, db } = createMigratedDb();
  sqlite.exec(`
    INSERT INTO stores (id, name, slug, created_at) VALUES (1, 'Toko', 'toko', '2026-12-18T00:00:00.000Z');
    INSERT INTO products (id, store_id, title, slug, is_active, created_at) VALUES (10001, 1, 'Holder', 'holder', 1, '2026-12-18T00:00:00.000Z');
    INSERT INTO landing_pages (id, slug, title, product_id, is_active, created_at, updated_at) VALUES
      ('lp-1', 'car-phone-holder-360', 'Holder 360', '10001', 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z'),
      ('lp-2', 'other-product-lp', 'Other LP', '10001', 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z');
  `);

  await createCustomDomain(db, {
    hostname: "Promo-Otomotif.com",
    mode: "lp_only",
    root_landing_page_id: "lp-1",
  });
  await assert.rejects(
    createCustomDomain(db, { hostname: "promo-otomotif.com" }),
    (error: unknown) => error instanceof CustomDomainError && error.status === 409,
  );

  const list = await listCustomDomains(db);
  assert.equal(list.length, 1);
  assert.equal(list[0].hostname, "promo-otomotif.com");
  assert.equal(list[0].mode, "lp_only");
  assert.equal(list[0].root_landing_page_slug, "car-phone-holder-360");

  sqlite.prepare("UPDATE landing_pages SET custom_domain_id = ? WHERE id = 'lp-1'").run(list[0].id);
  invalidateCustomDomainCache();

  const resolved = await findActiveCustomDomainByHost(db, "promo-otomotif.com");
  assert.ok(resolved);
  assert.equal(resolved.mode, "lp_only");
  assert.equal(resolved.allowedSlugs.has("car-phone-holder-360"), true);
  assert.equal(resolved.allowedSlugs.has("other-product-lp"), false);
  assert.equal(resolved.allowedProductIds.has("10001"), true);
  assert.equal(resolved.allowedProductIds.has("99999"), false);

  const activeHosts = await listActiveCustomDomainHosts(db);
  assert.equal(activeHosts.has("promo-otomotif.com"), true);

  // Deactivating invalidates cache so host stops resolving.
  await updateCustomDomain(db, list[0].id, { is_active: false });
  assert.equal(await findActiveCustomDomainByHost(db, "promo-otomotif.com"), null);

  await deleteCustomDomain(db, list[0].id);
  assert.equal((await listCustomDomains(db)).length, 0);

  // RBAC: owner and admin allowed; advertiser and customer_service denied.
  for (const role of ["owner", "admin"] as const) {
    assert.equal(canAccessAdminRoute(role, "/admin/settings/domains"), true);
    assert.equal(canAccessAdminRoute(role, "/api/admin/settings/domains"), true);
  }
  for (const role of ["advertiser", "customer_service"] as const) {
    assert.equal(canAccessAdminRoute(role, "/admin/settings/domains"), false);
    assert.equal(canAccessAdminRoute(role, "/api/admin/settings/domains"), false);
  }
});

test("ADR-038 middleware integration: primary host does 0 custom_domains queries; lp_only blocks non-LP routes with 404 no-store noindex and overrides tenant siteUrl", async () => {
  const ASTRO_STUB = "stub:astro-middleware-custom-domains";
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "astro:middleware") {
        return { url: ASTRO_STUB, shortCircuit: true };
      }
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        if (specifier.startsWith(".") && !/\.[a-z0-9]+$/i.test(specifier)) {
          return nextResolve(`${specifier}.ts`, context);
        }
        throw error;
      }
    },
    load(url, context, nextLoad) {
      if (url === ASTRO_STUB) {
        return {
          format: "module",
          source: "export const defineMiddleware = (handler) => handler;",
          shortCircuit: true,
        };
      }
      return nextLoad(url, context);
    },
  });
  const { createMiddleware } = await import("../middleware.ts");
  hooks.deregister();
  const onRequest = createMiddleware(async () => undefined);

  invalidateCustomDomainCache();
  const { sqlite } = createMigratedDb();
  sqlite.exec(`
    INSERT INTO stores (id, name, slug, site_url, created_at)
    VALUES (1, 'Toko Utama', 'toko-utama', 'https://primary-store.example', '2026-12-18T00:00:00.000Z');
    INSERT INTO products (id, store_id, title, slug, is_active, created_at)
    VALUES (10001, 1, 'Holder', 'holder', 1, '2026-12-18T00:00:00.000Z');
    INSERT INTO landing_pages (id, slug, title, product_id, is_active, created_at, updated_at) VALUES
      ('lp-1', 'car-phone-holder-360', 'Holder 360', '10001', 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z'),
      ('lp-2', 'other-winning-lp', 'Other LP', '10001', 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z');
  `);

  const queries: string[] = [];
  const trackedDb = {
    prepare(sql: string) {
      queries.push(sql);
      return new TestStmt(sqlite, sql);
    },
  } as unknown as D1Database;

  await createCustomDomain(trackedDb, {
    hostname: "promo-otomotif.example",
    mode: "lp_only",
    root_landing_page_id: "lp-1",
  });
  const [created] = await listCustomDomains(trackedDb);
  assert.ok(created);
  sqlite
    .prepare("UPDATE landing_pages SET custom_domain_id = ? WHERE id = 'lp-1'")
    .run(created.id);
  invalidateCustomDomainCache();

  async function runRequest(rawUrl: string) {
    const request = new Request(rawUrl);
    const url = new URL(rawUrl);
    const locals: Record<string, unknown> = {
      runtimeEnv: {
        PUBLIC_SITE_URL: "https://primary-store.example",
        OMS_DB: trackedDb,
      },
    };
    let rewritten: Request | null = null;
    const context = {
      request,
      url,
      locals,
      redirect: (location: string, status = 302) =>
        new Response(null, { status, headers: { location } }),
      rewrite: async (target: Request | string) => {
        rewritten = target instanceof Request ? target : new Request(new URL(target, url.origin));
        return new Response("rewritten", { status: 200 });
      },
    };
    const response = await onRequest(
      context as unknown as Parameters<typeof onRequest>[0],
      (async () => new Response("ok", { status: 200 })) as unknown as Parameters<typeof onRequest>[1],
    );
    assert.ok(response instanceof Response);
    return { response, locals, rewritten: rewritten as Request | null };
  }

  // 1. Primary host short-circuits with ZERO custom_domains D1 queries.
  queries.length = 0;
  const primaryRes = await runRequest("https://primary-store.example/car-phone-holder-360");
  assert.equal(primaryRes.response.status, 200);
  assert.equal(
    queries.some((sql) => sql.includes("custom_domains")),
    false,
    "primary host must never query custom_domains",
  );

  // 1b. Primary host with stores.site_url = NULL still short-circuits via PUBLIC_SITE_URL (I3).
  sqlite.exec("UPDATE stores SET site_url = NULL WHERE id = 1");
  queries.length = 0;
  const primaryEnvRes = await runRequest("https://primary-store.example/car-phone-holder-360");
  assert.equal(primaryEnvRes.response.status, 200);
  assert.equal(
    queries.some((sql) => sql.includes("custom_domains")),
    false,
    "primary host with NULL stores.site_url must fall back to PUBLIC_SITE_URL with 0 D1 reads",
  );
  sqlite.exec("UPDATE stores SET site_url = 'https://primary-store.example' WHERE id = 1");

  // 2. Disallowed routes on lp_only host return 404 + no-store + noindex, nofollow.
  for (const path of ["/hello", "/admin/orders", "/produk", "/sitemap.xml", "/robots.txt", "/other-winning-lp"]) {
    const { response } = await runRequest(`https://promo-otomotif.example${path}`);
    assert.equal(response.status, 404, `expected 404 for ${path}`);
    assert.equal(response.headers.get("cache-control"), "no-store", `no-store for ${path}`);
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow", `noindex for ${path}`);
  }

  // 3. Assigned LP on lp_only host succeeds and overrides locals.tenant.siteUrl.
  const allowedRes = await runRequest("https://promo-otomotif.example/car-phone-holder-360");
  assert.equal(allowedRes.response.status, 200);
  assert.equal(
    (allowedRes.locals.tenant as { siteUrl: string }).siteUrl,
    "https://promo-otomotif.example",
  );

  // 4. Root `/` rewrites to configured root LP preserving tracking query and stamping internal token (M2).
  const rootRes = await runRequest("https://promo-otomotif.example/?fbclid=test123");
  assert.equal(rootRes.response.status, 200);
  assert.ok(rootRes.rewritten);
  assert.equal(new URL(rootRes.rewritten.url).pathname, "/car-phone-holder-360");
  assert.equal(new URL(rootRes.rewritten.url).search, "?fbclid=test123");
  assert.ok(rootRes.rewritten.headers.get("x-adsbook-lp-root"));

  // 5. Internal root-LP rewrite bypasses edge cache, while spoofed client header does NOT (M2).
  assert.equal(
    edgeCacheRequest(
      rootRes.rewritten,
      new URL("https://promo-otomotif.example/car-phone-holder-360"),
    ),
    null,
  );
  assert.notEqual(
    edgeCacheRequest(
      new Request("https://promo-otomotif.example/car-phone-holder-360", {
        headers: { "x-adsbook-lp-root": "1" },
      }),
      new URL("https://promo-otomotif.example/car-phone-holder-360"),
    ),
    null,
    "spoofed client x-adsbook-lp-root header must not bypass edge cache",
  );

  // 6. Deactivating custom domain fails CLOSED with 404 no-store noindex (B2 — never exposes primary store).
  await updateCustomDomain(trackedDb, created.id, { is_active: false });
  for (const path of ["/", "/produk", "/car-phone-holder-360", "/hello"]) {
    const { response } = await runRequest(`https://promo-otomotif.example${path}`);
    assert.equal(response.status, 404, `inactive domain must return 404 on ${path}`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  }
});
