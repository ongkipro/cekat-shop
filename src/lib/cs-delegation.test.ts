import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      const isRelativeWithoutExtension =
        specifier.startsWith(".") && !/\.[a-z0-9]+$/i.test(specifier);
      if (!isRelativeWithoutExtension) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});
import {
  loadTodayWibCounts,
  pickCsSlot,
  resolveCsAssignment,
  wibDayStartUtcIso,
} from "./cs-assignment.ts";
import {
  assertOrdersInCsScope,
  csOrderScopePredicate,
  isOrderInCsScope,
  resolveCsScope,
} from "./cs-scope.ts";
import { csPerformanceReport } from "./insights.ts";
import { loadPublicOrderStatus } from "./order-status.ts";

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
      meta: { rows_read: 1 },
    };
  }
  async run() {
    const info = this.sqlite.prepare(this.sql).run(...this.values);
    return { success: true, results: [], meta: { changes: Number(info.changes) } };
  }
}

function asD1(sqlite: DatabaseSync): D1Database {
  return {
    prepare: (sql: string) => new TestStmt(sqlite, sql),
    async batch(statements: TestStmt[]) {
      const results = [];
      for (const stmt of statements) {
        if (/^\s*SELECT\b/i.test(stmt.sql)) {
          results.push(await stmt.all());
        } else {
          results.push(await stmt.run());
        }
      }
      return results;
    },
  } as unknown as D1Database;
}

function applyMigrationChain(sqlite: DatabaseSync) {
  const dir = new URL("../db/migrations/", import.meta.url);
  const files = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
  for (const file of files) {
    const sql = readFileSync(new URL(file, dir), "utf8").replace(/-->\s*statement-breakpoint/g, "");
    sqlite.exec(sql);
  }
}

function seedBaseStore(sqlite: DatabaseSync) {
  sqlite.exec(`
    DELETE FROM admin_credentials;
    DELETE FROM whatsapp_numbers;
    INSERT INTO stores (id, name, slug, support_whatsapp, created_at) VALUES (1, 'Toko Test', 'toko-test', '081200000001', '2026-12-18T00:00:00.000Z');
    INSERT INTO admin_credentials (id, username, password_hash, role, must_change_password, updated_at) VALUES
      (1, 'owner', 'hash', 'owner', 0, '2026-12-18T00:00:00.000Z'),
      (2, 'cs1', 'hash', 'customer_service', 0, '2026-12-18T00:00:00.000Z'),
      (3, 'cs2', 'hash', 'customer_service', 0, '2026-12-18T00:00:00.000Z'),
      (4, 'cs_unlinked', 'hash', 'customer_service', 0, '2026-12-18T00:00:00.000Z');
    INSERT INTO products (id, store_id, title, slug, is_active, created_at) VALUES
      (10001, 1, 'Produk A', 'produk-a', 1, '2026-12-18T00:00:00.000Z'),
      (10002, 1, 'Produk B', 'produk-b', 1, '2026-12-18T00:00:00.000Z');
    INSERT INTO product_variants (id, product_id, sku, title, price, weight_grams, stock) VALUES
      (1, 10001, 'SKU-A', 'Default', 150000, 250, 100),
      (2, 10002, 'SKU-B', 'Default', 200000, 300, 100);
    INSERT INTO whatsapp_numbers (id, label, phone, is_active, admin_credential_id, daily_lead_limit, is_backup, created_at) VALUES
      (1, 'CS Rani', '6281111111111', 1, 2, 2, 0, '2026-12-18T00:00:00.000Z'),
      (2, 'CS Budi', '6282222222222', 1, 3, 2, 0, '2026-12-18T00:00:00.000Z'),
      (3, 'CS Backup', '6283333333333', 1, NULL, 1, 1, '2026-12-18T00:00:00.000Z');
    INSERT INTO product_cs_assignments (product_id, whatsapp_number_id, created_at) VALUES
      (10001, 1, '2026-12-18T00:00:00.000Z');
  `);
}

test("ADR-037: wibDayStartUtcIso converts Asia/Jakarta midnight to exact UTC ISO string", () => {
  // 2026-12-18 16:59:59 UTC = 2026-12-18 23:59:59 WIB -> start is 2026-12-17T17:00:00.000Z
  assert.equal(wibDayStartUtcIso(new Date("2026-12-18T16:59:59.000Z")), "2026-12-17T17:00:00.000Z");
  // 2026-12-18 17:00:00 UTC = 2026-12-19 00:00:00 WIB -> start is 2026-12-18T17:00:00.000Z
  assert.equal(wibDayStartUtcIso(new Date("2026-12-18T17:00:00.000Z")), "2026-12-18T17:00:00.000Z");
});

test("REQ-284 & REQ-285: product pool, WIB quota excluding abandoned leads, backup fallback, overflow fail-open, and indexed query plan", async () => {
  const sqlite = new DatabaseSync(":memory:");
  applyMigrationChain(sqlite);
  seedBaseStore(sqlite);
  const db = asD1(sqlite);
  const now = new Date("2026-12-18T05:00:00.000Z"); // 12:00 WIB on 2026-12-18

  // 5 abandoned leads assigned to CS Rani MUST NOT burn daily quota (owner decision A2).
  for (let i = 1; i <= 5; i += 1) {
    sqlite.exec(`
      INSERT INTO orders (order_number, store_id, customer_name, customer_phone, address, province, city, district,
        total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at,
        assigned_whatsapp_id, assigned_cs_id, assigned_cs_name, assigned_whatsapp_phone)
      VALUES ('ABN-${10000 + i}', 1, 'Lead ${i}', '62812000000${i}', 'Jl Test', 'ID-JK', 'Jakarta', 'Tebet',
        150000, 0, 'cod', 'unpaid', 'abandoned', '2026-12-18T01:00:00.000Z',
        1, 2, 'CS Rani', '6281111111111');
    `);
  }
  const countsAfterAbandoned = await loadTodayWibCounts(db, [1, 2, 3], now);
  assert.equal(countsAfterAbandoned.get(1) ?? 0, 0, "abandoned leads must not burn daily quota");

  // Product A is assigned ONLY to CS Rani (id=1). First real order goes to CS Rani.
  const pick1 = await resolveCsAssignment(db, [10001], now);
  assert.equal(pick1?.whatsappId, 1);
  assert.equal(pick1?.overflow, false);

  // Fill CS Rani's cap (2 real orders today WIB).
  for (let i = 1; i <= 2; i += 1) {
    sqlite.exec(`
      INSERT INTO orders (order_number, store_id, customer_name, customer_phone, address, province, city, district,
        total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at,
        assigned_whatsapp_id, assigned_cs_id, assigned_cs_name, assigned_whatsapp_phone)
      VALUES ('INV-${20000 + i}', 1, 'Buyer ${i}', '62812999000${i}', 'Jl Test', 'ID-JK', 'Jakarta', 'Tebet',
        150000, 10000, 'cod', 'unpaid', 'pending', '2026-12-18T02:00:00.000Z',
        1, 2, 'CS Rani', '6281111111111');
    `);
  }

  // Product A's primary pool (CS Rani) is full -> falls back to Backup (id=3, cap 1).
  const pickBackup = await resolveCsAssignment(db, [10001], now);
  assert.equal(pickBackup?.whatsappId, 3);
  assert.equal(pickBackup?.overflow, false);

  // Fill Backup's cap (1 real order today WIB).
  sqlite.exec(`
    INSERT INTO orders (order_number, store_id, customer_name, customer_phone, address, province, city, district,
      total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at,
      assigned_whatsapp_id, assigned_cs_id, assigned_cs_name, assigned_whatsapp_phone)
    VALUES ('INV-20003', 1, 'Buyer 3', '628129990003', 'Jl Test', 'ID-JK', 'Jakarta', 'Tebet',
      150000, 10000, 'cod', 'unpaid', 'pending', '2026-12-18T03:00:00.000Z',
      3, NULL, 'CS Backup', '6283333333333');
  `);

  // Both primary and backup are full -> fail-open overflow to least-loaded primary slot (CS Rani), never blocks!
  const pickOverflow = await resolveCsAssignment(db, [10001], now);
  assert.equal(pickOverflow?.whatsappId, 1);
  assert.equal(pickOverflow?.overflow, true);

  // Unassigned Product B uses global non-backup pool (CS Rani=2 full, CS Budi=0 eligible) -> picks CS Budi!
  const pickGlobal = await resolveCsAssignment(db, [10002], now);
  assert.equal(pickGlobal?.whatsappId, 2);
  assert.equal(pickGlobal?.overflow, false);

  // Verify composite index backs the WIB daily count query (AUD-M6).
  const plan = sqlite
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT assigned_whatsapp_id, COUNT(*) AS cnt
         FROM orders
        WHERE assigned_whatsapp_id IN (1, 2, 3)
          AND shipping_status <> 'abandoned'
          AND created_at >= '2026-12-17T17:00:00.000Z'
        GROUP BY assigned_whatsapp_id`,
    )
    .all()
    .map((row) => String((row as { detail?: string }).detail || ""))
    .join(" | ");
  assert.match(plan, /orders_assigned_wa_created_idx/i);

  // Pure tie-breaker check.
  const pure = pickCsSlot({
    primaryPool: [
      { id: 10, label: "A", phone: "6281111111110", admin_credential_id: null, admin_username: null, daily_lead_limit: 5, is_backup: false },
      { id: 11, label: "B", phone: "6281111111111", admin_credential_id: null, admin_username: null, daily_lead_limit: 5, is_backup: false },
    ],
    backupPool: [],
    todayCounts: new Map([[10, 2], [11, 1]]),
  });
  assert.equal(pure?.whatsappId, 11);
});

test("REQ-286: /api/order-status returns server-assigned CS WhatsApp phone", async () => {
  const sqlite = new DatabaseSync(":memory:");
  applyMigrationChain(sqlite);
  seedBaseStore(sqlite);
  sqlite.exec(`
    INSERT INTO orders (id, order_number, public_status_token, store_id, customer_name, customer_phone, address, province, city, district,
      total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at,
      assigned_whatsapp_id, assigned_cs_id, assigned_cs_name, assigned_whatsapp_phone)
    VALUES (50, 'INV-10050', 'tok-50', 1, 'Siti', '6281234567890', 'Jl Mawar', 'ID-JK', 'Jakarta', 'Tebet',
      160000, 10000, 'cod', 'unpaid', 'pending', '2026-12-18T02:00:00.000Z',
      2, 3, 'CS Budi', '6282222222222');
    INSERT INTO order_items (order_id, variant_id, quantity, unit_price, weight_grams) VALUES (50, 2, 1, 150000, 300);
  `);
  const status = await loadPublicOrderStatus(asD1(sqlite), "50", "tok-50");
  assert.equal(status?.assigned_whatsapp_phone, "6282222222222");
});

test("REQ-287: CS scope restricts linked CS to own + unassigned orders, blocks out-of-scope bulk writes, and falls back for unlinked CS", async () => {
  const sqlite = new DatabaseSync(":memory:");
  applyMigrationChain(sqlite);
  seedBaseStore(sqlite);
  sqlite.exec(`
    INSERT INTO orders (id, order_number, store_id, customer_name, customer_phone, address, province, city, district,
      total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at,
      assigned_whatsapp_id, assigned_cs_id, assigned_cs_name, assigned_whatsapp_phone) VALUES
      (101, 'INV-10101', 1, 'Own Buyer', '628120000101', 'Jl A', 'ID-JK', 'Jakarta', 'Tebet', 100000, 10000, 'cod', 'unpaid', 'pending', '2026-12-18T01:00:00.000Z', 1, 2, 'CS Rani', '6281111111111'),
      (102, 'INV-10102', 1, 'Other CS Buyer', '628120000102', 'Jl B', 'ID-JK', 'Jakarta', 'Tebet', 200000, 10000, 'cod', 'unpaid', 'pending', '2026-12-18T01:05:00.000Z', 2, 3, 'CS Budi', '6282222222222'),
      (103, 'INV-10103', 1, 'Unassigned Buyer', '628120000103', 'Jl C', 'ID-JK', 'Jakarta', 'Tebet', 150000, 10000, 'cod', 'unpaid', 'pending', '2026-12-18T01:10:00.000Z', NULL, NULL, NULL, NULL);
  `);
  const db = asD1(sqlite);

  const cs1Scope = await resolveCsScope(db, { credentialId: 2, username: "cs1", role: "customer_service" });
  assert.equal(cs1Scope.restricted, true);
  assert.equal(cs1Scope.unlinkedFallback, false);
  assert.equal(cs1Scope.canReassign, false);
  assert.deepEqual(cs1Scope.whatsappIds, [1]);

  const pred = csOrderScopePredicate(cs1Scope);
  assert.ok(pred);
  const visibleIds = sqlite
    .prepare(`SELECT id FROM orders WHERE ${pred.sql} ORDER BY id`)
    .all(...(pred.params as SqlVal[]))
    .map((row) => Number((row as { id: number }).id));
  assert.deepEqual(visibleIds, [101, 103], "CS1 sees own order (101) + unassigned (103), NEVER CS2's order (102)");

  assert.equal(isOrderInCsScope(cs1Scope, { assigned_cs_id: 2, assigned_whatsapp_id: 1 }), true);
  assert.equal(isOrderInCsScope(cs1Scope, { assigned_cs_id: null, assigned_whatsapp_id: null }), true);
  assert.equal(isOrderInCsScope(cs1Scope, { assigned_cs_id: 3, assigned_whatsapp_id: 2 }), false);

  // Bulk write scope assertion rejects any batch containing CS2's order (H3).
  assert.equal(await assertOrdersInCsScope(db, cs1Scope, [101, 103]), true);
  assert.equal(await assertOrdersInCsScope(db, cs1Scope, [101, 102]), false);
  assert.equal(await assertOrdersInCsScope(db, cs1Scope, [102]), false);

  // Unlinked CS falls back to unscoped list with warning flag (M9).
  const unlinkedScope = await resolveCsScope(db, { credentialId: 4, username: "cs_unlinked", role: "customer_service" });
  assert.equal(unlinkedScope.restricted, false);
  assert.equal(unlinkedScope.unlinkedFallback, true);

  // CS Performance report aggregates per-CS totals, Belum FU, Closing, and WIB quota.
  sqlite.exec(`
    UPDATE orders SET cs_closing_status = 'closed' WHERE id = 101;
    INSERT INTO order_follow_ups (order_id, step, completed, note, updated_at, updated_by, revision)
    VALUES (101, 'welcome', 1, '', '2026-12-18T01:30:00.000Z', 'cs1', 1);
  `);
  const report = await csPerformanceReport(
    db,
    { start: "2026-12-18", end: "2026-12-18", days: 1 },
    {},
    new Date("2026-12-18T05:00:00.000Z"),
  );
  const rani = report.data.rows.find((row) => row.whatsapp_id === 1);
  const budi = report.data.rows.find((row) => row.whatsapp_id === 2);
  const unassigned = report.data.rows.find((row) => row.whatsapp_id === null);
  assert.equal(rani?.total_orders, 1);
  assert.equal(rani?.unfollowed_orders, 0);
  assert.equal(rani?.closing_orders, 1);
  assert.equal(rani?.closing_rate, 100);
  assert.equal(rani?.today_used, 1);
  assert.equal(rani?.daily_lead_limit, 2);
  assert.equal(budi?.total_orders, 1);
  assert.equal(budi?.unfollowed_orders, 1);
  assert.equal(budi?.closing_orders, 0);
  assert.equal(unassigned?.total_orders, 1);
});

test("H6: abandoned lead preserves its CS assignment on checkout promotion and CS conversion", async () => {
  const { persistOrder, recordAbandonedOrder } = await import("./order-persistence.ts");
  const { convertAbandonedLead } = await import("./abandoned-lead.ts");
  const sqlite = new DatabaseSync(":memory:");
  applyMigrationChain(sqlite);
  seedBaseStore(sqlite);
  sqlite.exec(`INSERT INTO warehouses (id, store_id, name, origin_area_id, pickup_address_id, address, city, province, is_primary) VALUES (1, 1, 'Gudang A', 'orig-1', 'pick-1', 'Jl Gudang', 'Jakarta', 'ID-JK', 1);`);
  const db = asD1(sqlite);

  // Lead for Produk B (global pool) is assigned to CS Rani (id=1, count=0).
  const lead1 = await recordAbandonedOrder(db, {
    customerName: "Pembeli Satu",
    customerPhone: "081234560001",
    variantId: 2,
    sourceHost: "promo.example.test",
  });
  const leadRow1 = sqlite
    .prepare("SELECT assigned_whatsapp_id, assigned_cs_name, source_host FROM orders WHERE id = ?")
    .get(lead1.id) as { assigned_whatsapp_id: number; assigned_cs_name: string; source_host: string };
  assert.equal(leadRow1.assigned_whatsapp_id, 1);
  assert.equal(leadRow1.source_host, "promo.example.test");

  // Fill CS Rani's cap with 2 real orders before Pembeli Satu converts.
  for (let i = 1; i <= 2; i += 1) {
    sqlite.exec(`
      INSERT INTO orders (order_number, store_id, customer_name, customer_phone, address, province, city, district,
        total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at,
        assigned_whatsapp_id, assigned_cs_id, assigned_cs_name, assigned_whatsapp_phone)
      VALUES ('INV-3000${i}', 1, 'Other ${i}', '62812777000${i}', 'Jl X', 'ID-JK', 'Jakarta', 'Tebet',
        150000, 10000, 'cod', 'unpaid', 'pending', '${new Date().toISOString()}',
        1, 2, 'CS Rani', '6281111111111');
    `);
  }

  // Promoting Pembeli Satu's abandoned lead via persistOrder MUST KEEP CS Rani (id=1), never re-rolling to CS Budi!
  const promoted = await persistOrder(db, {
    submitToken: "sb_keep_cs_123456",
    customerName: "Pembeli Satu",
    customerPhone: "6281234560001",
    address: "Jl Merdeka No 10",
    province: "ID-JK",
    city: "Jakarta Selatan",
    district: "Tebet",
    variantKey: "2",
    quantity: 1,
    shippingCost: 15000,
    paymentMethod: "cod",
    sourceHost: "promo.example.test",
  });
  assert.equal(promoted.assignedWhatsappId, 1, "promotion keeps lead's CS assignment");
  assert.equal(promoted.assignedWhatsappPhone, "6281111111111");

  // Second lead converted via admin CS convertAbandonedLead MUST ALSO KEEP its assigned CS!
  const lead2 = await recordAbandonedOrder(db, {
    customerName: "Pembeli Dua",
    customerPhone: "081234560002",
    variantId: 2,
  });
  const leadRow2Before = sqlite
    .prepare("SELECT assigned_whatsapp_id FROM orders WHERE id = ?")
    .get(lead2.id) as { assigned_whatsapp_id: number };
  assert.equal(leadRow2Before.assigned_whatsapp_id, 2, "CS Rani full -> lead 2 gets CS Budi");
  await convertAbandonedLead(db, lead2.id, {
    customerName: "Pembeli Dua",
    customerPhone: "081234560002",
    address: "Jl Sudirman 5",
    district: "Tebet",
    city: "Jakarta Selatan",
    province: "ID-JK",
    destinationAreaId: "area-1",
    variantId: 2,
    quantity: 1,
    warehouseId: 1,
    courierCode: "JNE",
    courierService: "REG",
    shippingCost: 15000,
    followedUpBy: "cs2",
  });
  const leadRow2After = sqlite
    .prepare("SELECT assigned_whatsapp_id, shipping_status FROM orders WHERE id = ?")
    .get(lead2.id) as { assigned_whatsapp_id: number; shipping_status: string };
  assert.equal(leadRow2After.shipping_status, "pending");
  assert.equal(leadRow2After.assigned_whatsapp_id, 2, "CS conversion preserves lead's assigned CS");
});

test("REQ-287 route-level negative auth: CS1 gets 404 on CS2 order across GET, PATCH, PUT follow-up, and bulk POST, and 403 on reassign-cs", async () => {
  const bulkRoute = await import("../pages/api/admin/orders/index.ts");
  const detailRoute = await import("../pages/api/admin/orders/[id].ts");
  const followUpRoute = await import("../pages/api/admin/orders/[id]/follow-up.ts");

  const sqlite = new DatabaseSync(":memory:");
  applyMigrationChain(sqlite);
  seedBaseStore(sqlite);
  sqlite.exec(`
    INSERT INTO orders (id, order_number, store_id, customer_name, customer_phone, address, province, city, district,
      total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at,
      assigned_whatsapp_id, assigned_cs_id, assigned_cs_name, assigned_whatsapp_phone) VALUES
      (201, 'INV-10201', 1, 'Milik CS1', '628120000201', 'Jl A', 'ID-JK', 'Jakarta', 'Tebet', 100000, 10000, 'cod', 'unpaid', 'pending', '2026-12-18T01:00:00.000Z', 1, 2, 'CS Rani', '6281111111111'),
      (202, 'INV-10202', 1, 'Milik CS2', '628120000202', 'Jl B', 'ID-JK', 'Jakarta', 'Tebet', 200000, 10000, 'cod', 'unpaid', 'pending', '2026-12-18T01:05:00.000Z', 2, 3, 'CS Budi', '6282222222222');
  `);
  const db = asD1(sqlite);
  const cs1Locals = {
    admin: { credentialId: 2, username: "cs1", role: "customer_service" as const, mustChangePassword: false },
    runtimeEnv: { OMS_DB: db },
    tenant: { siteUrl: "https://store.test" },
  };
  const ownerLocals = {
    admin: { credentialId: 1, username: "owner", role: "owner" as const, mustChangePassword: false },
    runtimeEnv: { OMS_DB: db },
    tenant: { siteUrl: "https://store.test" },
  };

  // GET detail on CS2's order -> 404
  const getRes = await detailRoute.GET({
    params: { id: "202" },
    url: new URL("https://store.test/api/admin/orders/202"),
    locals: cs1Locals,
  } as never);
  assert.equal(getRes.status, 404);

  // PATCH closing on CS2's order -> 404
  const patchRes = await detailRoute.PATCH({
    params: { id: "202" },
    request: new Request("https://store.test/api/admin/orders/202", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "set-cs-closing", cs_closing_status: "closed" }),
    }),
    locals: cs1Locals,
  } as never);
  assert.equal(patchRes.status, 404);

  // PUT follow-up on CS2's order -> 404
  const fuRes = await followUpRoute.PUT({
    params: { id: "202" },
    request: new Request("https://store.test/api/admin/orders/202/follow-up", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ step: "welcome", completed: true, note: "", revision: 0 }),
    }),
    locals: cs1Locals,
  } as never);
  assert.equal(fuRes.status, 404);

  // Bulk POST status targeting CS2's order -> 404
  const bulkRes = await bulkRoute.POST({
    request: new Request("https://store.test/api/admin/orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ order_ids: ["202"], status: "cancelled" }),
    }),
    locals: cs1Locals,
  } as never);
  assert.equal(bulkRes.status, 404);

  // CS1 cannot reassign even their own order -> 403
  const csReassign = await detailRoute.PATCH({
    params: { id: "201" },
    request: new Request("https://store.test/api/admin/orders/201", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "reassign-cs", whatsapp_number_id: 2 }),
    }),
    locals: cs1Locals,
  } as never);
  assert.equal(csReassign.status, 403);

  // Owner CAN reassign order 202 to CS1 -> 200
  const ownerReassign = await detailRoute.PATCH({
    params: { id: "202" },
    request: new Request("https://store.test/api/admin/orders/202", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "reassign-cs", whatsapp_number_id: 1 }),
    }),
    locals: ownerLocals,
  } as never);
  assert.equal(ownerReassign.status, 200);
  const reassignedRow = sqlite
    .prepare("SELECT assigned_whatsapp_id, assigned_cs_id FROM orders WHERE id = 202")
    .get() as { assigned_whatsapp_id: number; assigned_cs_id: number };
  assert.equal(reassignedRow.assigned_whatsapp_id, 1);
  assert.equal(reassignedRow.assigned_cs_id, 2);
});

test("REQ-287 B1 & I2: /api/admin/shipping enforces CS scope on GET/PATCH/POST and resolveCsScope fails closed on D1 error", async () => {
  const sqlite = new DatabaseSync(":memory:");
  applyMigrationChain(sqlite);
  const db = asD1(sqlite);
  seedBaseStore(sqlite);
  sqlite.exec(`
    INSERT INTO orders (
      id, order_number, store_id, customer_name, customer_phone, address, province, city, district,
      total_amount, shipping_cost, payment_method, payment_status, shipping_status,
      provider_order_id, cnote_no, assigned_whatsapp_id, assigned_cs_id, assigned_cs_name, created_at
    ) VALUES
      (301, 'INV-SHIP-CS1', 1, 'Pembeli 1', '6281111', 'Jl 1', 'Jawa Barat', 'Bandung', 'Coblong',
       100000, 10000, 'cod', 'unpaid', 'processing', 'PRV-1', 'AWB-1', 1, 2, 'CS-1', '2026-12-18T03:00:00.000Z'),
      (302, 'INV-SHIP-CS2', 1, 'Pembeli 2', '6282222', 'Jl 2', 'Jawa Barat', 'Bandung', 'Coblong',
       120000, 10000, 'cod', 'unpaid', 'processing', 'PRV-2', 'AWB-2', 2, 3, 'CS-2', '2026-12-18T03:05:00.000Z'),
      (303, 'INV-SHIP-NONE', 1, 'Pembeli 3', '6283333', 'Jl 3', 'Jawa Barat', 'Bandung', 'Coblong',
       130000, 10000, 'cod', 'unpaid', 'processing', 'PRV-3', 'AWB-3', NULL, NULL, NULL, '2026-12-18T03:10:00.000Z');
  `);

  const shippingRoute = await import("../pages/api/admin/shipping.ts");
  const cs1Locals = {
    runtimeEnv: { OMS_DB: db },
    admin: { credentialId: 2, username: "cs.satu", role: "customer_service", mustChangePassword: false },
  };

  // GET /api/admin/shipping returns only CS-1's + unassigned shipments (never CS-2's)
  const listRes = await shippingRoute.GET({
    url: new URL("https://store.test/api/admin/shipping?date=all"),
    locals: cs1Locals,
  } as never);
  assert.equal(listRes.status, 200);
  const listBody = (await listRes.json()) as {
    data: { shipments: Array<{ id: number; orderNumber: string }> };
  };
  assert.deepEqual(
    listBody.data.shipments.map((s) => s.id).sort((a, b) => a - b),
    [301, 303],
    "CS-1 must not see CS-2's shipment 302",
  );

  // PATCH update-status on CS-2's order -> 404
  const patchStatus = await shippingRoute.PATCH({
    request: new Request("https://store.test/api/admin/shipping", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "update-status", orderId: 302, status: "cancelled" }),
    }),
    locals: cs1Locals,
  } as never);
  assert.equal(patchStatus.status, 404);

  // PATCH sync-provider on CS-2's order -> 404
  const patchSync = await shippingRoute.PATCH({
    request: new Request("https://store.test/api/admin/shipping", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "sync-provider", orderIds: [302] }),
    }),
    locals: cs1Locals,
  } as never);
  assert.equal(patchSync.status, 404);

  // POST schedule-pickup including CS-2's order -> 404
  const futureWib = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const yyyy = futureWib.getUTCFullYear();
  const mm = String(futureWib.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(futureWib.getUTCDate()).padStart(2, "0");
  const postPickup = await shippingRoute.POST({
    request: new Request("https://store.test/api/admin/shipping", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "schedule-pickup",
        warehouseId: 1,
        scheduledAt: `${yyyy}-${mm}-${dd}T12:00:00+07:00`,
        orderIds: [301, 302],
      }),
    }),
    locals: cs1Locals,
  } as never);
  assert.equal(postPickup.status, 404);

  // I2: resolveCsScope fails CLOSED (throws) on D1 error rather than escalating to unlinkedFallback.
  const failingDb = {
    prepare() {
      return {
        bind() {
          return {
            async first() {
              throw new Error("D1 unavailable");
            },
            async all() {
              throw new Error("D1 unavailable");
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  await assert.rejects(
    resolveCsScope(failingDb, { credentialId: 2, username: "cs.satu", role: "customer_service" }),
    /D1 unavailable/,
  );
});
