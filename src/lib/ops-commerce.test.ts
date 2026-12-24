import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { hashApiKeySecret } from "./developer-api-keys.ts";
import { splitMigrationStatements } from "./schema-version.ts";

const resolver = registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || /\.[a-z0-9]+$/i.test(specifier)) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});
const { GET: catalogRoute } = await import("../pages/api/ops/v1/catalog.ts");
const { POST: quoteRoute } = await import("../pages/api/ops/v1/quote.ts");
resolver.deregister();

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function createStore() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
    for (const sql of splitMigrationStatements(readFileSync(new URL(name, dir), "utf8"))) {
      sqlite.exec(sql);
    }
  }
  sqlite.exec(`
    INSERT INTO stores (id, name, slug, created_at, mengantar_api_key, mengantar_base_url, cod_fee_bearer)
    VALUES (1, 'Toko Ops', 'toko-ops', '2026-01-01', 'stub-mengantar-key', 'https://mengantar.example.test', 'buyer');
    INSERT INTO products (id, store_id, title, slug, created_at, is_active)
    VALUES
      (1, 1, 'Serum Premium', 'serum-premium', '2026-01-01', 1),
      (2, 1, 'Produk Arsip', 'produk-arsip', '2026-01-01', 0);
    INSERT INTO product_variants (id, product_id, title, sku, price, compare_price, weight_grams)
    VALUES
      (10, 1, '30 ml', 'SRM-30', 120000, 150000, 250),
      (11, 1, '60 ml', 'SRM-60', 210000, NULL, 500),
      (20, 2, 'Arsip', 'OLD-01', 90000, NULL, 200);
    INSERT INTO warehouses (id, store_id, name, origin_area_id, pickup_address_id, address, city, province, is_primary, is_active)
    VALUES (1, 1, 'Gudang Pusat', 'origin-sby', 'pickup-1', 'Jl. Gudang 1', 'Surabaya', 'Jawa Timur', 1, 1);
    INSERT INTO courier_rules (store_id, courier_code, is_enabled, is_cod_enabled)
    VALUES
      (1, 'SiCepat', 1, 1),
      (1, 'JNE', 1, 0);
    INSERT INTO mengantar_areas (area_key, area_id, label, source, resolved_at)
    VALUES ('wonokromo|surabaya|jawa timur', 'dest-wnk', 'Wonokromo, Surabaya, Jawa Timur', 'resolve', '${new Date().toISOString()}');
  `);

  const database = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const stmt = {
        bind(...bound: unknown[]) {
          values = bound;
          return stmt;
        },
        async first() {
          return (sqlite.prepare(sql).get(...(values as never[])) as unknown) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...(values as never[])) };
        },
        async run() {
          const info = sqlite.prepare(sql).run(...(values as never[]));
          return {
            success: true,
            meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
          };
        },
      };
      return stmt;
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const s of statements) results.push(await s.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;

  const locals = { runtimeEnv: { OMS_DB: database } } as unknown as App.Locals;

  const addKey = async (secret: string, scopes: string, revoked = false) => {
    sqlite
      .prepare(
        `INSERT INTO developer_api_keys (name, key_hash, key_preview, created_by, created_at, scopes, rate_limit_per_minute, daily_quota, revoked_at)
         VALUES (?, ?, 'x', 'owner', '2026-01-01', ?, 600, 100000, ?)`,
      )
      .run(secret, await hashApiKeySecret(secret), scopes, revoked ? "2026-01-02" : null);
  };

  const audit = () =>
    sqlite
      .prepare("SELECT operation, outcome, status_code FROM headless_api_audit_events ORDER BY id")
      .all() as Array<{ operation: string; outcome: string; status_code: number }>;

  return { sqlite, database, locals, addKey, audit };
}

async function callCatalog(locals: App.Locals, query: string, secret?: string) {
  const url = new URL(`https://toko.test/api/ops/v1/catalog${query}`);
  const request = new Request(url, {
    method: "GET",
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
  });
  const response = await catalogRoute({ request, url, locals, params: {} } as never);
  return { response, body: (await response.json()) as Record<string, any> };
}

async function callQuote(locals: App.Locals, payload: unknown, secret?: string) {
  const url = new URL("https://toko.test/api/ops/v1/quote");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (secret) headers.authorization = `Bearer ${secret}`;
  const request = new Request(url, {
    method: "POST",
    headers,
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
  const response = await quoteRoute({ request, url, locals, params: {} } as never);
  return { response, body: (await response.json()) as Record<string, any> };
}

const VALID_QUOTE = {
  variant_id: 10,
  quantity: 2,
  district: "Wonokromo",
  city: "Surabaya",
  province: "Jawa Timur",
  payment_method: "cod",
} as const;

test("A-466a: Tahap 1 stays strictly read-only (chat-orders route not exposed) and enforces ops:catalog:read scope, no-CORS, no-store, and audit", async (t) => {
  assert.equal(
    existsSync(new URL("../pages/api/ops/v1/chat-orders.ts", import.meta.url)),
    false,
    "POST /api/ops/v1/chat-orders must stay deferred to A-466b",
  );

  const { sqlite, locals, addKey, audit } = createStore();
  t.after(() => sqlite.close());
  await addKey("catalog-key", "ops:catalog:read");
  await addKey("orders-read-key", "ops:orders:read");
  await addKey("orders-write-key", "ops:orders:write");
  await addKey("storefront-key", "catalog:read,shipping:read");
  await addKey("revoked-key", "ops:catalog:read", true);

  // Missing, invalid, and revoked keys -> 401
  assert.equal((await callCatalog(locals, "?sku=SRM-30")).response.status, 401);
  assert.equal((await callCatalog(locals, "?sku=SRM-30", "bogus")).response.status, 401);
  assert.equal((await callCatalog(locals, "?sku=SRM-30", "revoked-key")).response.status, 401);
  assert.equal((await callQuote(locals, VALID_QUOTE)).response.status, 401);

  // Keys lacking ops:catalog:read -> 403 API_SCOPE_FORBIDDEN
  for (const key of ["orders-read-key", "orders-write-key", "storefront-key"]) {
    const cRes = await callCatalog(locals, "?sku=SRM-30", key);
    assert.equal(cRes.response.status, 403, key);
    assert.equal(cRes.body.error.code, "API_SCOPE_FORBIDDEN");
    for (const [h] of cRes.response.headers) assert.doesNotMatch(h, /^access-control-/i);

    const qRes = await callQuote(locals, VALID_QUOTE, key);
    assert.equal(qRes.response.status, 403, key);
    assert.equal(qRes.body.error.code, "API_SCOPE_FORBIDDEN");
    for (const [h] of qRes.response.headers) assert.doesNotMatch(h, /^access-control-/i);
  }

  // Authorized ops:catalog:read succeeds with no-store, policy headers, zero CORS, and audit row
  const ok = await callCatalog(locals, "?sku=SRM-30", "catalog-key");
  assert.equal(ok.response.status, 200);
  assert.equal(ok.response.headers.get("cache-control"), "no-store");
  assert.ok(ok.response.headers.get("x-ratelimit-limit"));
  assert.ok(ok.response.headers.get("x-dailyquota-limit"));
  for (const [h] of ok.response.headers) assert.doesNotMatch(h, /^access-control-/i);
  assert.deepEqual(ok.body, {
    success: true,
    data: {
      variant_id: 10,
      sku: "SRM-30",
      product: "Serum Premium",
      variant: "30 ml",
      unit_price: 120000,
      compare_price: 150000,
      weight_grams: 250,
    },
  });

  // Nullable compare_price works cleanly
  const okNullCompare = await callCatalog(locals, "?sku=SRM-60", "catalog-key");
  assert.equal(okNullCompare.response.status, 200);
  assert.equal(okNullCompare.body.data.compare_price, null);

  // Invalid / inactive / unknown SKU -> 422
  assert.equal((await callCatalog(locals, "", "catalog-key")).body.error.code, "INVALID_INPUT");
  assert.equal((await callCatalog(locals, "?sku=BAD%0ASKU", "catalog-key")).body.error.code, "INVALID_INPUT");
  assert.equal((await callCatalog(locals, "?sku=OLD-01", "catalog-key")).body.error.code, "SKU_UNRESOLVED");
  sqlite.exec("UPDATE product_variants SET is_active = 0 WHERE sku = 'SRM-60'");
  assert.equal((await callCatalog(locals, "?sku=SRM-60", "catalog-key")).body.error.code, "SKU_UNRESOLVED", "a hidden variant is not for sale");
  assert.equal((await callCatalog(locals, "?sku=DOES-NOT-EXIST", "catalog-key")).body.error.code, "SKU_UNRESOLVED");

  const entries = audit();
  assert.ok(entries.some((e) => e.operation === "ops.commerceCatalog" && e.outcome === "allowed" && e.status_code === 200));
  assert.ok(entries.some((e) => e.operation === "ops.commerceQuote" && e.outcome === "scope_denied" && e.status_code === 403));
});

test("A-466a: POST /api/ops/v1/quote validates strict input, region/COD rules, computes Csai-matching quote_id fingerprint, and performs zero order writes", async (t) => {
  const { sqlite, locals, addKey } = createStore();
  t.after(() => sqlite.close());
  await addKey("catalog-key", "ops:catalog:read");

  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  let searchMode: "ok" | "ambiguous" = "ok";
  const estimateRates: Record<string, unknown> = {
    SiCepat: { price: 15000, estimate_delivery: "2-3 hari", unsupported: false, unsupported_cod: false },
    JNE: { price: 12000, estimate_delivery: "2-3 hari", unsupported: false, unsupported_cod: false }, // COD disabled by courier_rules
  };

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/order/estimate")) {
      return Response.json({ success: true, data: estimateRates });
    }
    if (url.pathname.includes("address")) {
      if (searchMode === "ambiguous") {
        return Response.json({
          success: true,
          data: [
            { _id: "area-1", DISTRICT_NAME: "Gubeng", CITY_NAME: "Surabaya", PROVINCE_NAME: "Jawa Timur", ZIP_CODE: "60281" },
            { _id: "area-2", DISTRICT_NAME: "Gubeng", CITY_NAME: "Surabaya", PROVINCE_NAME: "Jawa Timur", ZIP_CODE: "60282" },
          ],
        });
      }
      return Response.json({
        success: true,
        data: [
          { _id: "area-gubeng", DISTRICT_NAME: "Gubeng", CITY_NAME: "Surabaya", PROVINCE_NAME: "Jawa Timur", ZIP_CODE: "60281" },
        ],
      });
    }
    return Response.json({ success: false }, { status: 404 });
  }) as typeof fetch;

  // 1. Strict schema rejects tampered/extra fields, invalid payment method, bad quantity, bad JSON
  for (const bad of [
    "{not-json",
    { ...VALID_QUOTE, unit_price: 1 },
    { ...VALID_QUOTE, shipping: 0 },
    { ...VALID_QUOTE, payment_method: "qris" },
    { ...VALID_QUOTE, quantity: 0 },
    { ...VALID_QUOTE, quantity: 101 },
  ]) {
    const res = await callQuote(locals, bad, "catalog-key");
    assert.equal(res.response.status, 422);
    assert.equal(res.body.error.code, "INVALID_INPUT");
  }

  // 2. Unknown region -> 422 REGION_REQUIRED
  const badRegion = await callQuote(
    locals,
    { ...VALID_QUOTE, district: "Kecamatan Fiktif" },
    "catalog-key",
  );
  assert.equal(badRegion.response.status, 422);
  assert.equal(badRegion.body.error.code, "REGION_REQUIRED");

  // 3. COD-excluded province (Papua) -> 422 COD_UNAVAILABLE
  const papua = await callQuote(
    locals,
    {
      variant_id: 10,
      quantity: 1,
      district: "Abepura",
      city: "Jayapura",
      province: "Papua",
      payment_method: "cod",
    },
    "catalog-key",
  );
  assert.equal(papua.response.status, 422);
  assert.equal(papua.body.error.code, "COD_UNAVAILABLE");

  // 4. Ambiguous Mengantar destination -> 422 AMBIGUOUS_DESTINATION
  searchMode = "ambiguous";
  const ambig = await callQuote(
    locals,
    {
      variant_id: 10,
      quantity: 1,
      district: "Gubeng",
      city: "Surabaya",
      province: "Jawa Timur",
      payment_method: "cod",
    },
    "catalog-key",
  );
  assert.equal(ambig.response.status, 422);
  assert.equal(ambig.body.error.code, "AMBIGUOUS_DESTINATION");
  searchMode = "ok";

  // 5. Inactive product variant -> 404 VARIANT_NOT_FOUND
  const inactiveVar = await callQuote(
    locals,
    { ...VALID_QUOTE, variant_id: 20 },
    "catalog-key",
  );
  assert.equal(inactiveVar.response.status, 404);
  assert.equal(inactiveVar.body.error.code, "VARIANT_NOT_FOUND");

  // 6. Happy path with cod_fee_bearer = 'buyer' verifies Csai readRate SHA-256 fingerprint & dedup
  const quoted = await callQuote(locals, VALID_QUOTE, "catalog-key");
  assert.equal(quoted.response.status, 200);
  assert.equal(quoted.response.headers.get("cache-control"), "no-store");
  assert.equal(quoted.body.success, true);
  assert.equal(quoted.body.data.rates.length, 1, "JNE COD-disabled excluded and duplicate SiCepat deduped");
  const rate = quoted.body.data.rates[0];
  assert.equal(rate.warehouse_id, 1);
  assert.equal(rate.unit_price, 120000);
  assert.equal(rate.subtotal, 240000);
  assert.equal(rate.shipping, 15000);
  assert.ok(rate.buyer_cod_fee > 0, "buyer bears COD fee");
  assert.equal(rate.total, rate.subtotal + rate.shipping + rate.buyer_cod_fee);
  const expectedRouteId = sha256(["dest-wnk", "origin-sby", 1]);
  const expectedQuoteId = sha256([
    10,
    2,
    "Wonokromo",
    "Surabaya",
    "Jawa Timur",
    "cod",
    expectedRouteId,
    rate.courier,
    rate.service,
    rate.unit_price,
    rate.subtotal,
    rate.shipping,
    rate.buyer_cod_fee,
    rate.total,
  ]);
  assert.equal(rate.route_id, expectedRouteId);
  assert.equal(rate.quote_id, expectedQuoteId);

  // 7. Seller bears COD fee -> buyer_cod_fee === 0
  sqlite.exec("UPDATE stores SET cod_fee_bearer = 'seller' WHERE id = 1");
  const sellerQuoted = await callQuote(locals, VALID_QUOTE, "catalog-key");
  assert.equal(sellerQuoted.response.status, 200);
  assert.equal(sellerQuoted.body.data.rates[0].buyer_cod_fee, 0);
  assert.equal(sellerQuoted.body.data.rates[0].total, 255000);

  // 8. Missing Mengantar API key -> 503 COMMERCE_UNAVAILABLE
  sqlite.exec("UPDATE stores SET mengantar_api_key = NULL WHERE id = 1");
  const noKey = await callQuote(locals, VALID_QUOTE, "catalog-key");
  assert.equal(noKey.response.status, 503);
  assert.equal(noKey.body.error.code, "COMMERCE_UNAVAILABLE");

  // 9. Zero writes to orders, order_items, capi_event_outbox, or ops_idempotency_keys
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n, 0);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM order_items").get() as { n: number }).n, 0);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM capi_event_outbox").get() as { n: number }).n, 0);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM ops_idempotency_keys").get() as { n: number }).n, 0);
});

test("A-466a: runs cleanly against real local Miniflare/workerd D1 with all migrations", async (t) => {
  const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "export default { fetch() { return new Response('ok'); } }",
      d1Databases: ["OMS_DB"],
      outboundService: () => new Response(null, { status: 503 }),
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("OMS_DB");
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
    const stmts = splitMigrationStatements(readFileSync(new URL(name, dir), "utf8"));
    if (stmts.length) await db.batch(stmts.map((s) => db.prepare(s)));
  }
  await db.batch([
    db.prepare(
      "INSERT INTO stores (id, name, slug, created_at, mengantar_api_key, mengantar_base_url, cod_fee_bearer) VALUES (1, 'MF Store', 'mf', '2026-01-01', 'stub', 'https://mengantar.example.test', 'buyer')",
    ),
    db.prepare("INSERT INTO products (id, store_id, title, slug, created_at, is_active) VALUES (1, 1, 'Box', 'box', '2026-01-01', 1)"),
    db.prepare("INSERT INTO product_variants (id, product_id, title, sku, price, compare_price, weight_grams) VALUES (1, 1, 'Red', 'BOX-1', 50000, 60000, 300)"),
    db.prepare("INSERT INTO warehouses (id, store_id, name, origin_area_id, pickup_address_id, address, city, province, is_primary, is_active) VALUES (1, 1, 'Main', 'orig-1', 'pick-1', 'Jl. A', 'Surabaya', 'Jawa Timur', 1, 1)"),
    db.prepare("INSERT INTO courier_rules (store_id, courier_code, is_enabled, is_cod_enabled) VALUES (1, 'SiCepat', 1, 1)"),
    db.prepare("INSERT INTO mengantar_areas (area_key, area_id, label, source, resolved_at) VALUES ('wonokromo|surabaya|jawa timur', 'dest-1', 'Wonokromo', 'resolve', ?)").bind(new Date().toISOString()),
    db.prepare("INSERT INTO developer_api_keys (name, key_hash, key_preview, created_by, created_at, scopes, rate_limit_per_minute, daily_quota) VALUES ('mf-cat', ?, 'x', 'owner', '2026-01-01', 'ops:catalog:read', 600, 100000)").bind(await hashApiKeySecret("mf-cat")),
  ]);

  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = (async () =>
    Response.json({
      success: true,
      data: { SiCepat: { price: 11000, estimate_delivery: "2-3", unsupported: false, unsupported_cod: false } },
    })) as typeof fetch;

  const locals = { runtimeEnv: { OMS_DB: db } } as unknown as App.Locals;
  const cat = await callCatalog(locals, "?sku=BOX-1", "mf-cat");
  assert.equal(cat.response.status, 200);
  assert.equal(cat.body.data.variant_id, 1);
  assert.equal(cat.body.data.unit_price, 50000);

  const q = await callQuote(
    locals,
    {
      variant_id: 1,
      quantity: 1,
      district: "Wonokromo",
      city: "Surabaya",
      province: "Jawa Timur",
      payment_method: "cod",
    },
    "mf-cat",
  );
  assert.equal(q.response.status, 200);
  assert.equal(q.body.data.rates.length, 1);
  assert.equal(q.body.data.rates[0].shipping, 11000);
  assert.match(q.body.data.rates[0].quote_id, /^[a-f0-9]{64}$/);
});
