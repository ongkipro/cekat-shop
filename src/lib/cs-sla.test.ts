import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  averageMinutes,
  DEFAULT_CS_SLA_CONFIG,
  elapsedSlaMinutes,
  formatSlaDuration,
  parseCsSlaConfigPatch,
  percentileMinutes,
  type CsSlaConfig,
} from "./cs-sla.ts";
import { canAccessAdminRoute } from "./auth.ts";
import { csPerformanceReport } from "./insights.ts";
import { splitMigrationStatements } from "./schema-version.ts";
import { GET as GET_CS, PATCH as PATCH_CS } from "../pages/api/admin/insights/cs.ts";

type SqlVal = string | number | null | Uint8Array;

function createSqliteD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const raw = readFileSync(new URL(name, dir), "utf8");
    for (const stmt of splitMigrationStatements(raw)) {
      sqlite.exec(stmt);
    }
  }

  const db = {
    prepare(sql: string) {
      let bound: SqlVal[] = [];
      const stmt = {
        bind(...values: SqlVal[]) {
          bound = values;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          return (sqlite.prepare(sql).get(...bound) as T | undefined) ?? null;
        },
        async all<T = Record<string, unknown>>() {
          const results = sqlite.prepare(sql).all(...bound) as T[];
          return { results, success: true, meta: { rows_read: results.length } };
        },
        async run() {
          const info = sqlite.prepare(sql).run(...bound);
          return { success: true, meta: { changes: Number(info.changes ?? 0) } };
        },
      };
      return stmt;
    },
    async batch(statements: Array<{ all: () => Promise<unknown> }>) {
      const out = [];
      for (const s of statements) {
        out.push(await s.all());
      }
      return out;
    },
  } as unknown as D1Database;

  return { sqlite, db };
}

test("elapsedSlaMinutes computes exact 24h and WIB working-hours durations", () => {
  const mode24h: CsSlaConfig = { ...DEFAULT_CS_SLA_CONFIG, work_hours_enabled: false };
  const modeWork: CsSlaConfig = {
    response_target_minutes: 5,
    closing_target_minutes: 120,
    work_hours_enabled: true,
    work_start: "08:00",
    work_end: "21:00",
  };

  // Same-day inside working hours: 10:00 WIB -> 10:04:30 WIB (03:00Z -> 03:04:30Z)
  assert.equal(
    elapsedSlaMinutes("2026-12-18T03:00:00.000Z", "2026-12-18T03:04:30.000Z", mode24h),
    4.5,
  );
  assert.equal(
    elapsedSlaMinutes("2026-12-18T03:00:00.000Z", "2026-12-18T03:04:30.000Z", modeWork),
    4.5,
  );

  // Overnight order at 02:00 WIB (19:00Z prev day) followed up at 08:03 WIB (01:03Z)
  assert.equal(
    elapsedSlaMinutes("2026-12-17T19:00:00.000Z", "2026-12-18T01:03:00.000Z", mode24h),
    363,
  );
  assert.equal(
    elapsedSlaMinutes("2026-12-17T19:00:00.000Z", "2026-12-18T01:03:00.000Z", modeWork),
    3,
  );

  // Order responded BEFORE shift opens (02:00 WIB -> 07:30 WIB) = 0 work-hour minutes
  assert.equal(
    elapsedSlaMinutes("2026-12-17T19:00:00.000Z", "2026-12-18T00:30:00.000Z", modeWork),
    0,
  );

  // Multi-day span: Day 1 20:30 WIB (30m left) + Day 2 full (13h = 780m) + Day 3 08:15 WIB (15m) = 825m
  assert.equal(
    elapsedSlaMinutes("2026-12-16T13:30:00.000Z", "2026-12-18T01:15:00.000Z", modeWork),
    825,
  );

  // Negative/reversed timestamps clamp cleanly to 0
  assert.equal(
    elapsedSlaMinutes("2026-12-18T04:00:00.000Z", "2026-12-18T03:00:00.000Z", modeWork),
    0,
  );
});

test("parseCsSlaConfigPatch validates bounds and WIB clock ordering", () => {
  const valid = parseCsSlaConfigPatch({
    response_target_minutes: 5,
    closing_target_minutes: 90,
    work_hours_enabled: true,
    work_start: "08:00",
    work_end: "21:00",
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.config.response_target_minutes, 5);
    assert.equal(valid.config.closing_target_minutes, 90);
    assert.equal(valid.config.work_hours_enabled, true);
  }

  assert.equal(parseCsSlaConfigPatch({ response_target_minutes: 0 }).ok, false);
  assert.equal(parseCsSlaConfigPatch({ response_target_minutes: 1441 }).ok, false);
  assert.equal(parseCsSlaConfigPatch({ response_target_minutes: 5.5 }).ok, false);
  assert.equal(
    parseCsSlaConfigPatch({ response_target_minutes: 5, closing_target_minutes: 20000 }).ok,
    false,
  );
  assert.equal(
    parseCsSlaConfigPatch({
      response_target_minutes: 5,
      work_hours_enabled: true,
      work_start: "21:00",
      work_end: "08:00",
    }).ok,
    false,
  );
  assert.equal(
    parseCsSlaConfigPatch({
      response_target_minutes: 5,
      work_hours_enabled: true,
      work_start: "25:00",
      work_end: "21:00",
    }).ok,
    false,
  );
});

test("statistical and duration formatters behave deterministically", () => {
  assert.equal(averageMinutes([]), null);
  assert.equal(averageMinutes([2, 4, 9]), 5);
  assert.equal(percentileMinutes([1, 2, 3, 4, 100], 0.5), 3);
  assert.equal(percentileMinutes([1, 2, 3, 4, 100], 0), 1);
  assert.equal(percentileMinutes([1, 2, 3, 4, 100], 1), 100);
  assert.equal(formatSlaDuration(null), "—");
  assert.equal(formatSlaDuration(0.5), "30 dtk");
  assert.equal(formatSlaDuration(4.2), "4,2 mnt");
  assert.equal(formatSlaDuration(75), "1j 15m");
  assert.equal(formatSlaDuration(1500), "1h 1j");
});

test("CS SLA triggers preserve immutable first_followed_up_at and csPerformanceReport computes SLA, overdue queue, and WIB work-hours accurately", async (t) => {
  const { sqlite, db } = createSqliteD1();
  t.after(() => sqlite.close());

  sqlite.exec(`
    INSERT INTO stores (id, name, slug, created_at) VALUES (1, 'Toko Uji', 'toko-uji', '2026-12-01T00:00:00.000Z');
    INSERT INTO admin_credentials (id, username, password_hash, role, must_change_password, updated_at) VALUES
      (11, 'owner1', 'hash', 'owner', 0, '2026-12-01T00:00:00.000Z'),
      (12, 'cs_rani', 'hash', 'customer_service', 0, '2026-12-01T00:00:00.000Z'),
      (13, 'cs_budi', 'hash', 'customer_service', 0, '2026-12-01T00:00:00.000Z');
    INSERT INTO whatsapp_numbers (id, label, phone, is_active, admin_credential_id, daily_lead_limit, is_backup, created_at) VALUES
      (1, 'CS Rani', '6281111111111', 1, 12, 20, 0, '2026-12-01T00:00:00.000Z'),
      (2, 'CS Budi', '6282222222222', 1, 13, 20, 0, '2026-12-01T00:00:00.000Z');

    -- Order 101 (CS Rani): created 09:00 WIB (02:00Z), followed up 09:03 WIB (02:03Z) = 3m (within 5m SLA), closed 09:45 WIB (45m)
    -- Order 102 (CS Rani): overnight created 02:00 WIB (Dec 17 19:00Z -> Dec 18 02:00 WIB), followed up 08:03 WIB (01:03Z) = 363m (24h breach, 3m in work-hours!)
    -- Order 103 (CS Budi): created 09:30 WIB (02:30Z), UNFOLLOWED at 10:00 WIB (03:00Z) = 30m elapsed (25m overdue!)
    -- Order 104 (CS Budi): created 09:58 WIB (02:58Z), UNFOLLOWED at 10:00 WIB (03:00Z) = 2m elapsed (pending within 5m SLA)
    -- Order 105 (CS Budi): abandoned lead
    INSERT INTO orders (id, order_number, store_id, customer_name, customer_phone, address, province, city, district,
      total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at,
      assigned_whatsapp_id, assigned_cs_id, cs_closing_status, cs_closed_at)
    VALUES
      (101, 'INV-SLA-101', 1, 'Buyer Rahasia', '08120000101', 'Jl Rahasia 1', 'ID-JK', 'Jakarta', 'Tebet',
        200000, 15000, 'cod', 'unpaid', 'pending', '2026-12-18T02:00:00.000Z', 1, 12, 'closed', '2026-12-18T02:45:00.000Z'),
      (102, 'INV-SLA-102', 1, 'Buyer Malam', '08120000102', 'Jl Rahasia 2', 'ID-JK', 'Jakarta', 'Tebet',
        150000, 10000, 'manual_transfer', 'paid', 'processing', '2026-12-17T19:00:00.000Z', 1, 12, 'closed', '2026-12-18T01:30:00.000Z'),
      (103, 'INV-SLA-103', 1, 'Buyer Overdue', '08120000103', 'Jl Rahasia 3', 'ID-JK', 'Jakarta', 'Tebet',
        180000, 10000, 'cod', 'unpaid', 'pending', '2026-12-18T02:30:00.000Z', 2, 13, 'open', NULL),
      (104, 'INV-SLA-104', 1, 'Buyer Fresh', '08120000104', 'Jl Rahasia 4', 'ID-JK', 'Jakarta', 'Tebet',
        120000, 10000, 'cod', 'unpaid', 'pending', '2026-12-18T02:58:00.000Z', 2, 13, 'open', NULL),
      (105, 'LEAD-SLA-105', 1, 'Lead Budi', '08120000105', 'Jl Lead', 'ID-JK', 'Jakarta', 'Tebet',
        100000, 0, 'cod', 'unpaid', 'abandoned', '2026-12-18T02:10:00.000Z', 2, 13, NULL, NULL);

    INSERT INTO order_follow_ups (order_id, step, completed, note, updated_at, updated_by, revision) VALUES
      (101, 'welcome', 1, 'Sent WA', '2026-12-18T02:03:00.000Z', 'cs_rani', 1),
      (102, 'welcome', 1, 'Sent pagi', '2026-12-18T01:03:00.000Z', 'cs_rani', 1);
  `);

  // Verify trigger captured immutable first_followed_up_at, and later note edit does NOT overwrite it!
  sqlite.exec(`
    UPDATE order_follow_ups
       SET note = 'Edited note hours later', updated_at = '2026-12-18T06:00:00.000Z', revision = 2
     WHERE order_id = 101 AND step = 'welcome';
  `);
  const order101 = sqlite.prepare("SELECT first_followed_up_at FROM orders WHERE id = 101").get() as {
    first_followed_up_at: string;
  };
  assert.equal(order101.first_followed_up_at, "2026-12-18T02:03:00.000Z");

  // Default 24h mode, 5-minute target SLA, evaluated at 10:00 WIB (03:00Z)
  const now = new Date("2026-12-18T03:00:00.000Z");
  const report24h = await csPerformanceReport(
    db,
    { start: "2026-12-18", end: "2026-12-18", days: 1 },
    {},
    now,
  );
  assert.equal(report24h.data.sla_config.response_target_minutes, 5);
  assert.equal(report24h.data.sla_config.closing_target_minutes, 120);
  assert.equal(report24h.data.sla_config.work_hours_enabled, false);

  const rani24h = report24h.data.rows.find((row) => row.whatsapp_id === 1)!;
  const budi24h = report24h.data.rows.find((row) => row.whatsapp_id === 2)!;
  // Rani has 2 orders: 101 (3m within 5m) and 102 (363m breached in 24h mode) -> 50% SLA
  assert.equal(rani24h.within_response_sla, 1);
  assert.equal(rani24h.breached_response_sla, 1);
  assert.equal(rani24h.response_sla_rate, 50);
  // Budi has 1 overdue (103: 30m) + 1 fresh within SLA (104: 2m) + 1 abandoned lead
  assert.equal(budi24h.overdue_unfollowed, 1);
  assert.equal(budi24h.pending_within_sla, 1);
  assert.equal(budi24h.abandoned_leads, 1);
  assert.equal(budi24h.response_sla_rate, 0);

  // Overdue queue contains INV-SLA-103 (NOT INV-SLA-104) and NEVER leaks buyer PII!
  assert.equal(report24h.data.overdue_queue.length, 1);
  assert.equal(report24h.data.overdue_queue[0].order_number, "INV-SLA-103");
  assert.equal(report24h.data.overdue_queue[0].overdue_minutes, 25);
  assert.equal("customer_name" in report24h.data.overdue_queue[0], false);
  assert.equal("customer_phone" in report24h.data.overdue_queue[0], false);

  // Now switch SLA config to WIB Working Hours (08:00–21:00) via PATCH API as admin (Leader)
  const patchRes = await PATCH_CS({
    locals: { admin: { role: "admin", username: "leader1" }, runtimeEnv: { OMS_DB: db } },
    request: new Request("https://store.test/api/admin/insights/cs", {
      method: "PATCH",
      body: JSON.stringify({
        response_target_minutes: 5,
        closing_target_minutes: 120,
        work_hours_enabled: true,
        work_start: "08:00",
        work_end: "21:00",
      }),
    }),
  } as never);
  assert.equal(patchRes.status, 200);

  // Re-run report: overnight order 102 is now 3 minutes in WIB work hours -> Rani is 100% SLA!
  const reportWork = await csPerformanceReport(
    db,
    { start: "2026-12-18", end: "2026-12-18", days: 1 },
    {},
    now,
  );
  assert.equal(reportWork.data.sla_config.work_hours_enabled, true);
  const raniWork = reportWork.data.rows.find((row) => row.whatsapp_id === 1)!;
  assert.equal(raniWork.within_response_sla, 2);
  assert.equal(raniWork.breached_response_sla, 0);
  assert.equal(raniWork.response_sla_rate, 100);
  assert.equal(raniWork.avg_response_minutes, 3);
  assert.equal(raniWork.within_closing_sla, 2);
  assert.equal(raniWork.closing_sla_rate, 100);
});

test("CS Analytics page, GET, and PATCH SLA endpoints enforce Owner and Admin/Leader RBAC", async (t) => {
  const { sqlite, db } = createSqliteD1();
  t.after(() => sqlite.close());
  sqlite.exec(`INSERT INTO stores (id, name, slug, created_at) VALUES (1, 'Toko', 'toko', '2026-12-01T00:00:00.000Z');`);

  for (const path of ["/admin/analytics/cs", "/api/admin/insights/cs"]) {
    assert.equal(canAccessAdminRoute("owner", path), true, `owner must reach ${path}`);
    assert.equal(canAccessAdminRoute("admin", path), true, `admin/leader must reach ${path}`);
    assert.equal(canAccessAdminRoute("advertiser", path), false, `advertiser must not reach ${path}`);
    assert.equal(canAccessAdminRoute("customer_service", path), false, `cs must not reach ${path}`);
  }

  for (const role of ["advertiser", "customer_service"] as const) {
    const getRes = await GET_CS({
      locals: { admin: { role, username: `u_${role}` }, runtimeEnv: { OMS_DB: db } },
      url: new URL("https://store.test/api/admin/insights/cs?date_filter=this_month"),
    } as never);
    assert.equal(getRes.status, 403);

    const patchRes = await PATCH_CS({
      locals: { admin: { role, username: `u_${role}` }, runtimeEnv: { OMS_DB: db } },
      request: new Request("https://store.test/api/admin/insights/cs", {
        method: "PATCH",
        body: JSON.stringify({ response_target_minutes: 10 }),
      }),
    } as never);
    assert.equal(patchRes.status, 403);
  }

  const ownerGet = await GET_CS({
    locals: { admin: { role: "owner", username: "owner1" }, runtimeEnv: { OMS_DB: db } },
    url: new URL("https://store.test/api/admin/insights/cs?date_filter=this_month"),
  } as never);
  assert.equal(ownerGet.status, 200);
});
