import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { hashApiKeySecret } from "./developer-api-keys.ts";
import { applyOpsOrderCsClosing, purgeExpiredOpsIdempotencyKeys } from "./ops-cs-closing.ts";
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
const { GET: listRoute } = await import("../pages/api/ops/v1/orders/index.ts");
const { GET: detailRoute } = await import("../pages/api/ops/v1/orders/[number].ts");
const { PATCH: csClosingRoute } = await import("../pages/api/ops/v1/orders/[number]/cs-closing.ts");
resolver.deregister();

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
    INSERT INTO stores (id, name, slug, created_at) VALUES (1, 'Toko', 'toko', '2026-01-01');
    INSERT INTO products (id, store_id, title, slug, created_at) VALUES (1, 1, 'Pupuk', 'pupuk', '2026-01-01');
    INSERT INTO product_variants (id, product_id, title, sku, price) VALUES (1, 1, '1 L', 'PUP-1', 50000);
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
          const statement = sqlite.prepare(sql);
          if (statement.columns().length) {
            const results = statement.all(...(values as never[]));
            return { success: true, results, meta: { changes: results.length } };
          }
          const info = statement.run(...(values as never[]));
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
  let seq = 0;
  const addOrder = (fields: Record<string, unknown> = {}) => {
    seq += 1;
    const row = {
      store_id: 1,
      order_number: `INV-${20000 + seq}`,
      customer_name: "Budi Santoso",
      customer_phone: "081234567890",
      address: "Jl. Mawar 7",
      district: "Depok",
      city: "Sleman",
      province: "DI Yogyakarta",
      total_amount: 120_000,
      shipping_cost: 20_000,
      payment_method: "cod",
      payment_status: "unpaid",
      shipping_status: "pending",
      created_at: `2026-12-18T01:00:${String(seq).padStart(2, "0")}.000Z`,
      ...fields,
    };
    const cols = Object.keys(row);
    const info = sqlite
      .prepare(`INSERT INTO orders (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
      .run(...(Object.values(row) as never[]));
    const id = Number(info.lastInsertRowid);
    sqlite
      .prepare("INSERT INTO order_items (order_id, variant_id, quantity, unit_price, weight_grams) VALUES (?, 1, 2, 50000, 1000)")
      .run(id);
    return { id, order_number: String(row.order_number) };
  };

  const addKey = async (secret: string, scopes: string) => {
    sqlite
      .prepare(
        `INSERT INTO developer_api_keys (name, key_hash, key_preview, created_by, created_at, scopes, rate_limit_per_minute, daily_quota)
         VALUES (?, ?, 'x', 'owner', '2026-01-01', ?, 600, 100000)`,
      )
      .run(secret, await hashApiKeySecret(secret), scopes);
  };

  return { sqlite, database, locals, addOrder, addKey };
}

test("REQ-296: Ops orders read includes source_host, derived cs block, cs_closing_status filter (browse + sync), and PII-gated assigned_whatsapp_phone", async (t) => {
  const { sqlite, locals, addOrder, addKey } = createStore();
  t.after(() => sqlite.close());
  await addKey("key-read", "ops:orders:read");
  await addKey("key-pii", "ops:orders:read,ops:orders:read_pii");

  const oClosed = addOrder({
    source_host: "promo-a.example.test",
    assigned_cs_name: "CS Rani",
    assigned_whatsapp_phone: "6281234567890",
    cs_assignment_overflow: 1,
    cs_closing_status: "closed",
    cs_closed_at: "2026-12-18T01:15:00.000Z",
  });
  const oOpen = addOrder({
    source_host: "promo-b.example.test",
    assigned_cs_name: "CS Budi",
    assigned_whatsapp_phone: "6289876543210",
    cs_closing_status: null,
  });
  const oPaidDerivedClosed = addOrder({
    payment_method: "manual_transfer",
    payment_status: "paid",
    cs_closing_status: null,
  });
  const oVoid = addOrder({
    shipping_status: "cancelled",
    stock_restored_at: "2026-12-18T02:00:00.000Z",
    cs_closing_status: "closed",
  });

  // Detail without PII omits assigned_whatsapp_phone completely
  const plainRes = await detailRoute({
    request: new Request(`https://toko.test/api/ops/v1/orders/${oClosed.order_number}`, {
      headers: { authorization: "Bearer key-read" },
    }),
    url: new URL(`https://toko.test/api/ops/v1/orders/${oClosed.order_number}`),
    params: { number: oClosed.order_number },
    locals,
  } as never);
  assert.equal(plainRes.status, 200);
  const plain = ((await plainRes.json()) as { data: Record<string, any> }).data;
  assert.equal(plain.attribution.source_host, "promo-a.example.test");
  assert.deepEqual(plain.cs, {
    closing_status: "closed",
    raw_closing_status: "closed",
    closed_at: "2026-12-18T01:15:00.000Z",
    assigned_cs_name: "CS Rani",
    assignment_overflow: true,
  });
  assert.equal("assigned_whatsapp_phone" in plain.cs, false);
  assert.doesNotMatch(JSON.stringify(plain), /6281234567890/);

  // Detail with read_pii includes assigned_whatsapp_phone
  const piiRes = await detailRoute({
    request: new Request(`https://toko.test/api/ops/v1/orders/${oClosed.order_number}`, {
      headers: { authorization: "Bearer key-pii" },
    }),
    url: new URL(`https://toko.test/api/ops/v1/orders/${oClosed.order_number}`),
    params: { number: oClosed.order_number },
    locals,
  } as never);
  const pii = ((await piiRes.json()) as { data: Record<string, any> }).data;
  assert.equal(pii.cs.assigned_whatsapp_phone, "6281234567890");

  // Filter cs_closing_status in browse mode
  const listByStatus = async (query: string) => {
    const url = new URL(`https://toko.test/api/ops/v1/orders?${query}`);
    const res = await listRoute({
      request: new Request(url, { headers: { authorization: "Bearer key-read" } }),
      url,
      params: {},
      locals,
    } as never);
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  const closedList = await listByStatus("cs_closing_status=closed");
  assert.deepEqual(
    closedList.body.data.map((row: { id: number }) => row.id).sort(),
    [oClosed.id, oPaidDerivedClosed.id].sort(),
  );
  const openList = await listByStatus("cs_closing_status=open");
  assert.deepEqual(openList.body.data.map((row: { id: number }) => row.id), [oOpen.id]);
  const voidList = await listByStatus("cs_closing_status=void");
  assert.deepEqual(voidList.body.data.map((row: { id: number }) => row.id), [oVoid.id]);

  // Works in updated_since sync mode too
  const syncedClosed = await listByStatus("cs_closing_status=closed&updated_since=2020-01-01T00:00:00Z");
  assert.equal(syncedClosed.status, 200);
  assert.deepEqual(
    syncedClosed.body.data.map((row: { id: number }) => row.id).sort(),
    [oClosed.id, oPaidDerivedClosed.id].sort(),
  );

  // Invalid filter rejected with 400
  const invalid = await listByStatus("cs_closing_status=bogus");
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.code, "FILTER_INVALID");
});

test("REQ-297: a same-millisecond close replays the receipt with the timestamp stamped by 0075", async (t) => {
  const { sqlite, database, addOrder, addKey } = createStore();
  t.after(() => sqlite.close());
  await addKey("writer", "ops:orders:write");
  const now = new Date("2025-01-01T00:00:00.000Z");
  const order = addOrder({ updated_at: now.toISOString() });
  const close = () => applyOpsOrderCsClosing({
    database, apiKeyId: 1, pii: false, orderNumber: order.order_number, now,
    idempotencyKeyHeader: "same-ms",
    body: { cs_closing_status: "closed", expected_previous_status: "open" },
  });
  const first = await close();
  const saved = sqlite.prepare("SELECT cs_closing_status, updated_at FROM orders WHERE id = ?").get(order.id)!;
  assert.equal(saved.cs_closing_status, "closed");
  assert.notEqual(saved.updated_at, now.toISOString());
  assert.equal(first.status, 200);
  assert.ok(first.ok && !first.replayed);
  assert.equal(JSON.parse(first.rawBody).data.updated_at, saved.updated_at);
  const receipts = sqlite.prepare("SELECT response_body FROM ops_idempotency_keys").all();
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].response_body, first.rawBody);
  assert.deepEqual(await close(), { ...first, replayed: true });
});

test("REQ-297: a competing close with the same timestamp cannot satisfy a stale write guard", async (t) => {
  const { sqlite, database, addOrder, addKey } = createStore();
  t.after(() => sqlite.close());
  await addKey("writer", "ops:orders:write");
  const order = addOrder({ updated_at: "2025-01-01T00:00:00.000Z" });
  const now = new Date("2025-01-01T00:00:01.000Z");
  const batch = database.batch.bind(database);
  database.batch = (statements) => {
    sqlite.prepare("UPDATE orders SET cs_closing_status = 'closed', cs_closed_at = ?, updated_at = ? WHERE id = ?")
      .run(now.toISOString(), now.toISOString(), order.id);
    return batch(statements);
  };
  const outcome = await applyOpsOrderCsClosing({
    database,
    apiKeyId: 1, pii: false, orderNumber: order.order_number, now,
    idempotencyKeyHeader: "lost-race",
    body: { cs_closing_status: "closed", expected_previous_status: "open" },
  });
  assert.equal(outcome.status, 409);
  assert.ok(!outcome.ok && outcome.code === "STATUS_CONFLICT");
  assert.equal(sqlite.prepare("SELECT 1 FROM ops_idempotency_keys").get(), undefined);
});

test("REQ-297: PATCH /api/ops/v1/orders/{number}/cs-closing enforces scope, idempotency, conflict checks, and ADR-039 isolation", async (t) => {
  const { sqlite, database, locals, addOrder, addKey } = createStore();
  t.after(() => sqlite.close());
  await addKey("key-read-only", "ops:orders:read");
  await addKey("key-write", "ops:orders:read,ops:orders:write");
  await addKey("key-write-pii", "ops:orders:read,ops:orders:read_pii,ops:orders:write");

  const order = addOrder({
    assigned_cs_name: "CS Rani",
    assigned_whatsapp_phone: "6281234567890",
    payment_method: "cod",
    payment_status: "unpaid",
    shipping_status: "pending",
  });
  sqlite.prepare("UPDATE orders SET updated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(order.id);
  const voidOrder = addOrder({
    shipping_status: "cancelled",
    stock_restored_at: "2026-12-18T02:00:00.000Z",
  });

  const patch = async (
    number: string,
    secret: string,
    body: unknown,
    idemKey?: string,
  ) => {
    const url = new URL(`https://toko.test/api/ops/v1/orders/${number}/cs-closing`);
    const headers: Record<string, string> = {
      authorization: `Bearer ${secret}`,
      "content-type": "application/json",
    };
    if (idemKey !== undefined) headers["Idempotency-Key"] = idemKey;
    const response = await csClosingRoute({
      request: new Request(url, { method: "PATCH", headers, body: JSON.stringify(body) }),
      url,
      params: { number },
      locals,
    } as never);
    return { response, body: (await response.json()) as Record<string, any> };
  };

  // 1. Key without ops:orders:write -> 403
  const forbidden = await patch(order.order_number, "key-read-only", { cs_closing_status: "closed" }, "idem-1");
  assert.equal(forbidden.response.status, 403);
  assert.equal(forbidden.body.error.code, "API_SCOPE_FORBIDDEN");

  // 2. Missing or invalid Idempotency-Key -> 400
  const missingKey = await patch(order.order_number, "key-write", { cs_closing_status: "closed" });
  assert.equal(missingKey.response.status, 400);
  assert.equal(missingKey.body.error.code, "IDEMPOTENCY_KEY_REQUIRED");
  const badKey = await patch(order.order_number, "key-write", { cs_closing_status: "closed" }, "has space");
  assert.equal(badKey.response.status, 400);
  assert.equal(badKey.body.error.code, "IDEMPOTENCY_KEY_INVALID");

  // 3. First write sets closed (200), advances updated_at, never touches payment/shipping/confirmed_at/capi
  const first = await patch(
    order.order_number,
    "key-write",
    { cs_closing_status: "closed", expected_previous_status: "open" },
    "idem-close-1",
  );
  assert.equal(first.response.status, 200);
  assert.equal(first.response.headers.get("x-idempotency-replayed"), null);
  assert.equal(first.body.data.cs.closing_status, "closed");
  assert.equal("assigned_whatsapp_phone" in first.body.data.cs, false);
  const afterFirst = sqlite
    .prepare("SELECT cs_closing_status, cs_closed_at, updated_at, payment_status, shipping_status, confirmed_at FROM orders WHERE id = ?")
    .get(order.id) as Record<string, string | null>;
  assert.equal(afterFirst.cs_closing_status, "closed");
  assert.ok(afterFirst.cs_closed_at);
  assert.ok(String(afterFirst.updated_at) > "2026-01-01T00:00:00.000Z");
  assert.equal(afterFirst.payment_status, "unpaid");
  assert.equal(afterFirst.shipping_status, "pending");
  assert.equal(afterFirst.confirmed_at, null);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM capi_event_outbox").get() as { n: number }).n, 0);

  // 4. Replay with same Idempotency-Key + same body returns cached 200 without second write
  const replay = await patch(
    order.order_number,
    "key-write",
    { cs_closing_status: "closed", expected_previous_status: "open" },
    "idem-close-1",
  );
  assert.equal(replay.response.status, 200);
  assert.equal(replay.response.headers.get("x-idempotency-replayed"), "true");
  assert.deepEqual(replay.body, first.body);
  const afterReplay = sqlite
    .prepare("SELECT cs_closed_at, updated_at FROM orders WHERE id = ?")
    .get(order.id) as Record<string, string | null>;
  assert.equal(afterReplay.cs_closed_at, afterFirst.cs_closed_at);
  assert.equal(afterReplay.updated_at, afterFirst.updated_at);

  // 5. Same Idempotency-Key with DIFFERENT payload -> 409 IDEMPOTENCY_KEY_CONFLICT
  const conflictKey = await patch(
    order.order_number,
    "key-write",
    { cs_closing_status: "lost" },
    "idem-close-1",
  );
  assert.equal(conflictKey.response.status, 409);
  assert.equal(conflictKey.body.error.code, "IDEMPOTENCY_KEY_CONFLICT");

  // 6. New Idempotency-Key with stale expected_previous_status: "open" -> 409 STATUS_CONFLICT
  const stale = await patch(
    order.order_number,
    "key-write",
    { cs_closing_status: "lost", expected_previous_status: "open" },
    "idem-close-2",
  );
  assert.equal(stale.response.status, 409);
  assert.equal(stale.body.error.code, "STATUS_CONFLICT");

  // 7. Void/cancelled order -> 409 ORDER_VOID
  const voidRes = await patch(
    voidOrder.order_number,
    "key-write",
    { cs_closing_status: "closed" },
    "idem-void-1",
  );
  assert.equal(voidRes.response.status, 409);
  assert.equal(voidRes.body.error.code, "ORDER_VOID");

  // 8. Unknown order -> 404 ORDER_NOT_FOUND
  const missing = await patch("INV-99999", "key-write", { cs_closing_status: "closed" }, "idem-404");
  assert.equal(missing.response.status, 404);
  assert.equal(missing.body.error.code, "ORDER_NOT_FOUND");

  // 9. Purge expired idempotency rows cleanly
  sqlite.exec("UPDATE ops_idempotency_keys SET expires_at = '2020-01-01T00:00:00.000Z'");
  const purged = await purgeExpiredOpsIdempotencyKeys(database, new Date("2026-12-19T00:00:00.000Z"));
  assert.equal(purged, 1);

  // 10. R3 Blocker #1 regression: revoking ops:orders:read_pii strips PII immediately on cached replay!
  const piiOrder = addOrder({
    assigned_cs_name: "CS Rani",
    assigned_whatsapp_phone: "6281999888777",
    ad_click_ids: JSON.stringify({ fbclid: "fb.secret.99" }),
  });
  const withPii = await patch(
    piiOrder.order_number,
    "key-write-pii",
    { cs_closing_status: "closed" },
    "idem-pii-revoke-1",
  );
  assert.equal(withPii.response.status, 200);
  assert.equal(withPii.body.data.cs.assigned_whatsapp_phone, "6281999888777");
  assert.equal(withPii.body.data.customer.phone, "081234567890");
  // Owner revokes ops:orders:read_pii from the key while keeping ops:orders:write
  sqlite
    .prepare("UPDATE developer_api_keys SET scopes = 'ops:orders:read,ops:orders:write' WHERE name = 'key-write-pii'")
    .run();
  const afterRevokeReplay = await patch(
    piiOrder.order_number,
    "key-write-pii",
    { cs_closing_status: "closed" },
    "idem-pii-revoke-1",
  );
  assert.equal(afterRevokeReplay.response.status, 200);
  assert.equal(afterRevokeReplay.response.headers.get("x-idempotency-replayed"), "true");
  assert.equal("customer" in afterRevokeReplay.body.data, false);
  assert.equal("assigned_whatsapp_phone" in afterRevokeReplay.body.data.cs, false);
  assert.equal("click_ids" in afterRevokeReplay.body.data.attribution, false);
  assert.doesNotMatch(JSON.stringify(afterRevokeReplay.body), /6281999888777|081234567890|fb\.secret\.99/);

  // 11. R3 Blocker #2 regression: atomic optimistic lock refuses raced void/status transition without writing forged 200 ledger row
  const raceOrder = addOrder({ shipping_status: "pending", cs_closing_status: null });
  let raceInjected = false;
  const racingDb = {
    prepare(sql: string) {
      return database.prepare(sql);
    },
    async batch(statements: unknown[]) {
      if (!raceInjected) {
        raceInjected = true;
        // Order becomes cancelled right between initial SELECT and atomic batch!
        sqlite
          .prepare("UPDATE orders SET shipping_status = 'cancelled', stock_restored_at = '2026-12-18T05:00:00.000Z' WHERE id = ?")
          .run(raceOrder.id);
      }
      return (database.batch as (s: unknown[]) => Promise<unknown[]>)(statements);
    },
  } as unknown as D1Database;
  const racedOutcome = await applyOpsOrderCsClosing({
    database: racingDb,
    apiKeyId: 2,
    pii: false,
    orderNumber: raceOrder.order_number,
    idempotencyKeyHeader: "idem-race-void-1",
    body: { cs_closing_status: "closed", expected_previous_status: "open" },
  });
  assert.equal(racedOutcome.ok, false);
  if (!racedOutcome.ok) {
    assert.equal(racedOutcome.status, 409);
    assert.equal(racedOutcome.code, "ORDER_VOID");
  }
  const forgedRow = sqlite
    .prepare("SELECT 1 FROM ops_idempotency_keys WHERE idempotency_key = 'idem-race-void-1'")
    .get();
  assert.equal(forgedRow, undefined, "no forged 200 replay row may be persisted on raced ORDER_VOID");
});
