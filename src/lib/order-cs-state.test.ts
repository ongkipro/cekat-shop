import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  deriveEffectiveCsClosing,
  effectiveCsClosingSql,
  hasCompletedFollowUp,
  orderFollowedUpSql,
} from "./order-cs-state.ts";
import { orderListFilter } from "./order-list-filter.ts";

function migrationSql(suffix: string): string {
  const dir = new URL("../db/migrations/", import.meta.url);
  const name = readdirSync(dir).find((file) => file.endsWith(suffix));
  if (!name) throw new Error(`missing migration ending with ${suffix}`);
  return readFileSync(new URL(name, dir), "utf8").replace(/-->\s*statement-breakpoint/g, "");
}

function createOrderDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL UNIQUE,
      payment_method TEXT NOT NULL DEFAULT 'cod',
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      shipping_status TEXT NOT NULL DEFAULT 'pending',
      stock_restored_at TEXT,
      created_at TEXT NOT NULL DEFAULT '2026-12-18T00:00:00.000Z'
    );
  `);
  sqlite.exec(migrationSql("_order_follow_ups.sql"));
  sqlite.exec(migrationSql("_order_cs_closing.sql"));
  return sqlite;
}

test("REQ-280: WA CRM chips use shadcn button variants (white todo, emerald-700 done >= 4.5:1)", () => {
  const groupSource = readFileSync(
    new URL("../components/admin/CrmActionGroup.tsx", import.meta.url),
    "utf8",
  );
  const buttonSource = readFileSync(
    new URL("../components/ui/button.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(groupSource, /WA_TODO|WA_DONE|#25D366/, "no inline WA colour strings in CrmActionGroup");
  assert.match(groupSource, /variant:\s*done\s*\?\s*'waDone'\s*:\s*'waTodo'/);
  assert.match(buttonSource, /waTodo:\s*\n?\s*"[^"]*bg-white[^"]*text-slate-700/);
  assert.match(buttonSource, /waDone:\s*\n?\s*"[^"]*bg-emerald-700[^"]*text-white/);
});

test("REQ-281: Belum FU / Sudah FU derives from completed = 1 (an undone row with completed = 0 stays Belum FU)", () => {
  assert.equal(hasCompletedFollowUp([]), false);
  assert.equal(hasCompletedFollowUp([{ completed: 0 }]), false, "undone correction is NOT Sudah FU");
  assert.equal(hasCompletedFollowUp([{ completed: 0 }, { completed: 1 }]), true);

  const db = createOrderDb();
  db.exec(`
    INSERT INTO orders (id, order_number, payment_status, shipping_status, stock_restored_at) VALUES
      (1, 'INV-10001', 'unpaid', 'pending', NULL),
      (2, 'INV-10002', 'unpaid', 'pending', NULL),
      (3, 'INV-10003', 'unpaid', 'pending', NULL),
      (4, 'INV-10004', 'unpaid', 'cancelled', '2026-12-18T01:00:00.000Z');
    INSERT INTO order_follow_ups (order_id, step, completed, note, updated_at, updated_by, revision) VALUES
      (2, 'welcome', 0, 'salah pencet', '2026-12-18T00:05:00.000Z', 'cs1', 2),
      (3, 'welcome', 1, '', '2026-12-18T00:06:00.000Z', 'cs1', 1);
  `);

  const unfollowedFilter = orderListFilter(new URLSearchParams("follow_up=unfollowed"));
  assert.equal(unfollowedFilter.ok, true);
  if (!unfollowedFilter.ok) return;
  const unfollowedIds = db
    .prepare(`SELECT id FROM orders WHERE ${unfollowedFilter.parts.join(" AND ")} ORDER BY id`)
    .all(...(unfollowedFilter.params as Array<string | number>))
    .map((row) => (row as { id: number }).id);
  assert.deepEqual(unfollowedIds, [1, 2], "order 2 (completed=0 correction) stays Belum FU; void order 4 excluded");

  const followedFilter = orderListFilter(new URLSearchParams("follow_up=followed"));
  assert.equal(followedFilter.ok, true);
  if (!followedFilter.ok) return;
  const followedIds = db
    .prepare(`SELECT id FROM orders WHERE ${followedFilter.parts.join(" AND ")} ORDER BY id`)
    .all(...(followedFilter.params as Array<string | number>))
    .map((row) => (row as { id: number }).id);
  assert.deepEqual(followedIds, [3]);

  // Verify composite index backs the EXISTS subquery (M2).
  const plan = db
    .prepare(`EXPLAIN QUERY PLAN SELECT id FROM orders WHERE ${orderFollowedUpSql()}`)
    .all()
    .map((row) => String((row as { detail?: string }).detail || ""))
    .join(" | ");
  assert.match(plan, /order_follow_ups_order_completed_idx|USING COVERING INDEX/i);
});

test("REQ-282 & ADR-039: effective CS closing derives paid/shipped as closed, void as never closed, and has zero writes outside the CS endpoint", () => {
  assert.equal(deriveEffectiveCsClosing({ shippingStatus: "pending", paymentStatus: "unpaid", csClosingStatus: null }), "open");
  assert.equal(deriveEffectiveCsClosing({ shippingStatus: "pending", paymentStatus: "unpaid", csClosingStatus: "closed" }), "closed");
  assert.equal(deriveEffectiveCsClosing({ shippingStatus: "pending", paymentStatus: "paid", csClosingStatus: null }), "closed");
  assert.equal(deriveEffectiveCsClosing({ shippingStatus: "shipped", paymentStatus: "unpaid", csClosingStatus: null }), "closed");
  assert.equal(
    deriveEffectiveCsClosing({
      shippingStatus: "cancelled",
      paymentStatus: "unpaid",
      stockRestoredAt: "2026-12-18T00:00:00.000Z",
      csClosingStatus: "closed",
    }),
    "void",
    "cancelled/void orders never count as Closing",
  );

  const db = createOrderDb();
  db.exec(`
    INSERT INTO orders (id, order_number, payment_status, shipping_status, stock_restored_at, cs_closing_status) VALUES
      (1, 'INV-10001', 'unpaid', 'pending', NULL, NULL),
      (2, 'INV-10002', 'unpaid', 'pending', NULL, 'closed'),
      (3, 'INV-10003', 'paid', 'pending', NULL, NULL),
      (4, 'INV-10004', 'unpaid', 'shipped', NULL, NULL),
      (5, 'INV-10005', 'unpaid', 'cancelled', '2026-12-18T00:00:00.000Z', 'closed');
  `);
  const closedFilter = orderListFilter(new URLSearchParams("cs_closing=closed"));
  assert.equal(closedFilter.ok, true);
  if (!closedFilter.ok) return;
  const closedIds = db
    .prepare(`SELECT id FROM orders WHERE ${closedFilter.parts.join(" AND ")} ORDER BY id`)
    .all(...(closedFilter.params as Array<string | number>))
    .map((row) => (row as { id: number }).id);
  assert.deepEqual(closedIds, [2, 3, 4], "manual closed, paid, and shipped all read closed; cancelled never does");

  // SQL derivation matches pure TS derivation for every row.
  const sqlRows = (db
    .prepare(`SELECT id, ${effectiveCsClosingSql()} AS eff FROM orders ORDER BY id`)
    .all() as Array<{ id: number; eff: string }>).map((row) => ({
    id: Number(row.id),
    eff: String(row.eff),
  }));
  assert.deepEqual(sqlRows, [
    { id: 1, eff: "open" },
    { id: 2, eff: "closed" },
    { id: 3, eff: "closed" },
    { id: 4, eff: "closed" },
    { id: 5, eff: "void" },
  ]);

  // ADR-039 + REQ-297 structural invariant: only admin orders/[id].ts and
  // ops-cs-closing.ts write cs_closing_status (never lifecycle/dispatch/payment).
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry);
      return statSync(full).isDirectory() ? walk(full) : [full];
    });
  const writers = walk("src")
    .filter((file) => (file.endsWith(".ts") || file.endsWith(".tsx")) && !file.endsWith(".test.ts"))
    .filter((file) => /SET[\s\S]{0,120}\bcs_closing_status\s*=/.test(readFileSync(file, "utf8")))
    .sort();
  assert.deepEqual(writers, [
    "src/lib/ops-cs-closing.ts",
    "src/pages/api/admin/orders/[id].ts",
  ]);
});
