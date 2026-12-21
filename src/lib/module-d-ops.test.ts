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
import { canAccessAdminRoute } from "./auth.ts";
import {
  addBlockedPhone,
  AntiSpamValidationError,
  BLOCKED_PHONE_REJECT_MESSAGE,
  BlockedPhoneConflictError,
  checkCheckoutAntiSpam,
  deleteBlockedPhone,
  isPhoneBlocked,
  listBlockedPhones,
  loadCheckoutAntiSpamConfig,
  parseCheckoutAntiSpamInput,
  updateCheckoutAntiSpamConfig,
} from "./checkout-antispam.ts";
import {
  createOrderReason,
  deleteOrDeactivateOrderReason,
  listOrderReasons,
  OrderReasonConflictError,
  validateOrderReasonForTransition,
} from "./order-reasons.ts";
import { orderListFilter } from "./order-list-filter.ts";
import { persistOrder } from "./order-persistence.ts";
import {
  SOURCE_PAGE_PATH_MANUAL,
  SOURCE_SLUG_MANUAL_FILTER,
  SOURCE_SLUG_NONE_FILTER,
  sourceFacetStatement,
  sourceSlugPredicate,
} from "./source-slug.ts";
import { landingRanking } from "./insights.ts";
import { POST as recordAbandonedPost } from "../pages/api/record-abandoned-order.ts";
import {
  DELETE as antiSpamDelete,
  GET as antiSpamGet,
  PATCH as antiSpamPatch,
  POST as antiSpamPost,
} from "../pages/api/admin/settings/anti-spam.ts";
import {
  DELETE as reasonsDelete,
  GET as reasonsGet,
  PATCH as reasonsPatch,
  POST as reasonsPost,
} from "../pages/api/admin/order-reasons.ts";
import { GET as manualOrderGet, POST as manualOrderPost } from "../pages/api/admin/orders/manual.ts";

type SqlValue = null | number | string;

const MIGRATIONS_DIR = new URL("../db/migrations/", import.meta.url);

function createMigratedSqlite(): DatabaseSync {
  const sqlite = new DatabaseSync(":memory:");
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const name of files) {
    const sql = readFileSync(new URL(name, MIGRATIONS_DIR), "utf8").replaceAll(
      "--> statement-breakpoint",
      "",
    );
    sqlite.exec(sql);
  }
  return sqlite;
}

class D1Statement {
  readonly sqlite: DatabaseSync;
  readonly sql: string;
  readonly values: SqlValue[];
  constructor(sqlite: DatabaseSync, sql: string, values: SqlValue[] = []) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.values = values;
  }
  bind(...values: SqlValue[]) {
    return new D1Statement(this.sqlite, this.sql, values);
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
    return this.execute();
  }
  execute() {
    if (/^\s*SELECT\b/i.test(this.sql) || /\bRETURNING\b/i.test(this.sql)) {
      const results = this.sqlite.prepare(this.sql).all(...this.values);
      return { success: true, results, meta: { changes: results.length, rows_read: 1 } };
    }
    const info = this.sqlite.prepare(this.sql).run(...this.values);
    return { success: true, results: [], meta: { changes: Number(info.changes), rows_read: 1 } };
  }
}

function asD1(sqlite: DatabaseSync): D1Database {
  return {
    prepare: (sql: string) => new D1Statement(sqlite, sql),
    async batch(statements: D1Statement[]) {
      sqlite.exec("BEGIN");
      try {
        const out = statements.map((s) => s.execute());
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Database;
}

function seedStoreAndProduct(sqlite: DatabaseSync) {
  const now = "2026-12-21T00:00:00.000Z";
  sqlite.exec(`
    INSERT INTO stores (id, name, slug, cod_fee_bearer, payment_fee_bearer, created_at)
    VALUES (1, 'Toko Uji Module D', 'toko-uji', 'buyer', 'seller', '${now}');
    INSERT INTO products (id, store_id, title, slug, is_active, created_at)
    VALUES (10, 1, 'Serum Uji', 'serum-uji', 1, '${now}');
    INSERT INTO product_variants (id, product_id, title, sku, price, weight_grams)
    VALUES (101, 10, '30 ml', 'SRM-30', 120000, 250);
    INSERT OR REPLACE INTO admin_credentials (id, username, role, password_hash, updated_at)
    VALUES
      (1, 'owner1', 'owner', 'hash1', '${now}'),
      (2, 'cs_siti', 'customer_service', 'hash2', '${now}'),
      (3, 'cs_budi', 'customer_service', 'hash3', '${now}'),
      (4, 'cs_baru', 'customer_service', 'hash4', '${now}');
    INSERT INTO whatsapp_numbers (id, label, phone, is_active, admin_credential_id, daily_lead_limit, is_backup, created_at)
    VALUES
      (1, 'CS Siti', '628111111111', 1, 2, 50, 0, '${now}'),
      (2, 'CS Budi', '628222222222', 1, 3, 50, 0, '${now}');
    INSERT INTO warehouses (id, store_id, name, origin_area_id, pickup_address_id, address, city, province, is_primary, is_active)
    VALUES (1, 1, 'Gudang Pusat', '1001', 'pic-1', 'Jl. Gudang 1', 'Jakarta Pusat', 'DKI Jakarta', 1, 1);
    INSERT OR REPLACE INTO courier_rules (store_id, courier_code, is_enabled, is_cod_enabled)
    VALUES (1, 'jne', 1, 1);
  `);
}

function jsonReq(url: string, method: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function makeLocals(
  db: D1Database,
  admin?: { username: string; role: "owner" | "admin" | "advertiser" | "customer_service"; credentialId?: number },
  extraEnv: Record<string, unknown> = {},
): App.Locals {
  return {
    admin: admin
      ? {
          username: admin.username,
          role: admin.role,
          jti: "jti-test",
          iat: 0,
          exp: 9999999999,
          credentialId: admin.credentialId,
        }
      : null,
    tenant: {
      name: "Toko Uji",
      adminName: "Toko Uji Admin",
      siteUrl: "https://toko.test",
      locale: "id-ID",
    },
    runtimeEnv: {
      OMS_DB: db,
      ...extraEnv,
    },
    runtime: {
      env: {
        OMS_DB: db,
        ...extraEnv,
      },
      ctx: { waitUntil: () => {} },
    },
  } as unknown as App.Locals;
}

test("REQ-293: phone blocklist normalizes 08/+62/0062/62 variants, enforces anti-spam rules on checkout, and gates admin RBAC", async () => {
  const sqlite = createMigratedSqlite();
  seedStoreAndProduct(sqlite);
  const db = asD1(sqlite);

  // RBAC checks
  assert.equal(canAccessAdminRoute("owner", "/admin/settings/anti-spam"), true);
  assert.equal(canAccessAdminRoute("admin", "/admin/settings/anti-spam"), true);
  assert.equal(canAccessAdminRoute("customer_service", "/admin/settings/anti-spam"), false);
  assert.equal(canAccessAdminRoute("advertiser", "/admin/settings/anti-spam"), false);
  assert.equal(canAccessAdminRoute("customer_service", "/api/admin/settings/anti-spam"), false);
  assert.equal(canAccessAdminRoute("admin", "/api/admin/settings/anti-spam"), true);

  // Admin API RBAC enforcement: CS and advertiser denied on ALL verbs (review A2)
  for (const deniedUser of [
    { username: "cs_siti", role: "customer_service" as const, credentialId: 2 },
    { username: "adv1", role: "advertiser" as const },
  ]) {
    const locals = makeLocals(db, deniedUser);
    const url = new URL("https://toko.test/api/admin/settings/anti-spam");
    assert.equal((await antiSpamGet({ locals, url } as never)).status, 403);
    assert.equal((await antiSpamPost({ request: jsonReq(url.href, "POST", { phone: "081234567890" }), locals } as never)).status, 403);
    assert.equal(
      (await antiSpamPatch({ request: jsonReq(url.href, "PATCH", { checkout_min_address_chars: 15, checkout_rate_limit_max: 10, checkout_rate_limit_window_min: 1 }), locals } as never)).status,
      403,
    );
    assert.equal((await antiSpamDelete({ request: jsonReq(url.href, "DELETE", { id: 1 }), locals, url } as never)).status, 403);
  }

  // Add blocked phone in 08 format -> stored as 62...
  const added = await addBlockedPhone(db, {
    phone: "0812-3456-7890",
    reason: "RTS berulang 3x",
    blockedBy: "owner1",
  });
  assert.equal(added.phone_normalized, "6281234567890");
  await assert.rejects(
    () => addBlockedPhone(db, { phone: "+62 812 3456 7890", blockedBy: "owner1" }),
    BlockedPhoneConflictError,
  );

  // All AUD-M12 variants match blocklist
  assert.equal(await isPhoneBlocked(db, "081234567890"), true);
  assert.equal(await isPhoneBlocked(db, "+62 812-3456-7890"), true);
  assert.equal(await isPhoneBlocked(db, "006281234567890"), true);
  assert.equal(await isPhoneBlocked(db, "6281234567890"), true);
  assert.equal(await isPhoneBlocked(db, "081299998888"), false);

  // Update checkout anti-spam config bounds
  assert.throws(
    () => parseCheckoutAntiSpamInput({ checkout_min_address_chars: 4, checkout_rate_limit_max: 10, checkout_rate_limit_window_min: 1 }),
    AntiSpamValidationError,
  );
  await updateCheckoutAntiSpamConfig(db, {
    minAddressChars: 25,
    rateLimitMax: 5,
    rateLimitWindowMin: 2,
  });
  const cfg = await loadCheckoutAntiSpamConfig(db);
  assert.deepEqual(cfg, { minAddressChars: 25, rateLimitMax: 5, rateLimitWindowMin: 2 });

  // 1) Shared checkout guard rejects short address dynamically (15 chars < 25)
  const shortGuard = await checkCheckoutAntiSpam(db, {
    address: "Jl. Pendek No 1",
    customerPhone: "081299998888",
  });
  assert.equal(shortGuard.allowed, false);
  if (!shortGuard.allowed) {
    assert.equal(shortGuard.status, 422);
    assert.match(shortGuard.error, /minimal 25 karakter/i);
  }

  // 2) Blocked phone (+62 & 0062 variants) rejected with 403 generic copy (never leaks blocklist)
  for (const variant of ["+62 812-3456-7890", "006281234567890"]) {
    const blockedGuard = await checkCheckoutAntiSpam(db, {
      address: "Jl. Merdeka Raya Nomor 123 RT 01 RW 02 Jakarta Pusat",
      customerPhone: variant,
    });
    assert.equal(blockedGuard.allowed, false);
    if (!blockedGuard.allowed) {
      assert.equal(blockedGuard.status, 403);
      assert.equal(blockedGuard.code, "ORDER_REJECTED");
      assert.equal(blockedGuard.error, BLOCKED_PHONE_REJECT_MESSAGE);
      assert.doesNotMatch(blockedGuard.error, /blokir|blocklist|blacklist/i);
    }
  }

  // 3) Abandoned lead capture endpoint also refuses blocked phone with 403
  const abnBlocked = await recordAbandonedPost({
    request: jsonReq(
      "https://toko.test/api/record-abandoned-order",
      "POST",
      { customer_name: "Spammer Lead", customer_phone: "+6281234567890", variant_id: 101 },
      { "cf-connecting-ip": "1.2.3.7" },
    ),
    locals: makeLocals(db),
  } as never);
  assert.equal(abnBlocked.status, 403);
  const abnJson = (await abnBlocked.json()) as { code?: string; error?: string };
  assert.equal(abnJson.code, "ORDER_REJECTED");
  assert.doesNotMatch(abnJson.error || "", /blokir|blocklist|blacklist/i);

  // Verify public checkout routes wire checkCheckoutAntiSpam + loadCheckoutAntiSpamConfig
  for (const file of [
    "../pages/api/submit-order.ts",
    "../pages/api/submit-middle-order.ts",
    "../pages/api/v1/checkout.ts",
  ]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(src, /checkCheckoutAntiSpam/);
    assert.match(src, /loadCheckoutAntiSpamConfig/);
  }

  // Admin API POST/PATCH & delete work cleanly for owner
  const ownerAntiSpam = makeLocals(db, { username: "owner1", role: "owner", credentialId: 1 });
  const patchRes = await antiSpamPatch({
    request: jsonReq("https://toko.test/api/admin/settings/anti-spam", "PATCH", {
      checkout_min_address_chars: 12,
      checkout_rate_limit_max: 8,
      checkout_rate_limit_window_min: 3,
    }),
    locals: ownerAntiSpam,
  } as never);
  assert.equal(patchRes.status, 200);

  const postRes = await antiSpamPost({
    request: jsonReq("https://toko.test/api/admin/settings/anti-spam", "POST", {
      phone: "085712345678",
      reason: "Fake order",
    }),
    locals: ownerAntiSpam,
  } as never);
  assert.equal(postRes.status, 201);

  assert.equal((await listBlockedPhones(db, "0857")).length, 1);
  assert.equal(await deleteBlockedPhone(db, added.id), true);
  assert.equal(await isPhoneBlocked(db, "081234567890"), false);
});

test("REQ-292: structured close/cancel/lost reasons enforce RBAC, category matching, ADR-039 orthogonality, and order filtering", async () => {
  const sqlite = createMigratedSqlite();
  seedStoreAndProduct(sqlite);
  const db = asD1(sqlite);

  // Create reasons
  const closeReason = await createOrderReason(db, { label: "Fix COD via WA", category: "closing" });
  const cancelReason = await createOrderReason(db, { label: "Ongkir terlalu mahal", category: "cancel" });
  const lostReason = await createOrderReason(db, { label: "No respon 24 jam", category: "lost" });
  await assert.rejects(
    () => createOrderReason(db, { label: "Ongkir terlalu mahal", category: "cancel" }),
    OrderReasonConflictError,
  );

  // RBAC: CS can GET reasons, cannot POST/PATCH/DELETE; advertiser denied on all (review A1)
  assert.equal(canAccessAdminRoute("customer_service", "/api/admin/order-reasons"), true);
  const csLocals = makeLocals(db, { username: "cs_siti", role: "customer_service", credentialId: 2 });
  const advLocals = makeLocals(db, { username: "adv1", role: "advertiser" });
  const reasonsUrl = new URL("https://toko.test/api/admin/order-reasons");
  assert.equal((await reasonsGet({ locals: csLocals, url: reasonsUrl } as never)).status, 200);
  assert.equal((await reasonsGet({ locals: advLocals, url: reasonsUrl } as never)).status, 403);
  for (const writeLocals of [csLocals, advLocals]) {
    assert.equal((await reasonsPost({ request: jsonReq(reasonsUrl.href, "POST", { label: "Coba Write", category: "cancel" }), locals: writeLocals } as never)).status, 403);
    assert.equal((await reasonsPatch({ request: jsonReq(reasonsUrl.href, "PATCH", { id: closeReason.id, label: "Ubah Ilegal" }), locals: writeLocals } as never)).status, 403);
    assert.equal((await reasonsDelete({ request: jsonReq(reasonsUrl.href, "DELETE", { id: closeReason.id }), locals: writeLocals, url: reasonsUrl } as never)).status, 403);
  }

  // Category validation rejects mismatch
  const wrongCat = await validateOrderReasonForTransition(db, cancelReason.id, ["closing"]);
  assert.equal(wrongCat.ok, false);
  const rightCat = await validateOrderReasonForTransition(db, closeReason.id, ["closing"]);
  assert.equal(rightCat.ok, true);

  // Create two orders via persistOrder
  const o1 = await persistOrder(db, {
    submitToken: "tok-reason-order-00001",
    customerName: "Pembeli Satu",
    customerPhone: "6281200000001",
    address: "Jl. Mawar No 10 Jakarta Pusat",
    province: "DKI Jakarta",
    city: "Jakarta Pusat",
    district: "Gambir",
    variantKey: "101",
    quantity: 1,
    shippingCost: 15000,
    paymentMethod: "cod",
    sourcePagePath: "/promo-serum",
  });
  const o2 = await persistOrder(db, {
    submitToken: "tok-reason-order-00002",
    customerName: "Pembeli Dua",
    customerPhone: "6281200000002",
    address: "Jl. Melati No 20 Jakarta Pusat",
    province: "DKI Jakarta",
    city: "Jakarta Pusat",
    district: "Gambir",
    variantKey: "101",
    quantity: 1,
    shippingCost: 15000,
    paymentMethod: "cod",
    sourcePagePath: "/promo-serum",
  });

  // Route-level PATCH tests for set-cs-closing, set-cs-note, CS-scope gate, and bulk cancel (reviews A3, A4, A5, B2, B3)
  const { PATCH: orderDetailPatch } = await import("../pages/api/admin/orders/[id].ts");
  const { POST: ordersBulkPost } = await import("../pages/api/admin/orders/index.ts");
  const ownerLocals = makeLocals(db, { username: "owner1", role: "owner", credentialId: 1 });
  // Assign o1 to CS Siti (whatsapp_number id 1) so CS Budi is out of scope
  sqlite
    .prepare(
      "UPDATE orders SET assigned_whatsapp_id = 1, assigned_cs_id = 2, assigned_cs_name = 'CS Siti' WHERE id = ?",
    )
    .run(o1.id);

  // B3: advertiser gets 403, out-of-scope CS Budi gets 404 on set-cs-note
  const patchOrder = (id: number, body: unknown, locals: App.Locals) =>
    orderDetailPatch({ params: { id: String(id) }, request: jsonReq(`https://toko.test/api/admin/orders/${id}`, "PATCH", body), locals } as never);

  assert.equal((await patchOrder(o1.id, { action: "set-cs-note", cs_note: "hack" }, advLocals)).status, 403);
  assert.equal(
    (await patchOrder(o1.id, { action: "set-cs-note", cs_note: "hack" }, makeLocals(db, { username: "cs_budi", role: "customer_service", credentialId: 3 }))).status,
    404,
  );

  // set-cs-closing sets closed + closing reason + note without touching payment/shipping
  assert.equal(
    (await patchOrder(o1.id, { action: "set-cs-closing", cs_closing_status: "closed", cs_reason_id: closeReason.id, cs_note: "Pembeli minta kirim besok pagi" }, csLocals)).status,
    200,
  );

  // A3/A4: set-cs-note requires cs_note (400 if omitted) and ignores cs_reason_id
  assert.equal((await patchOrder(o1.id, { action: "set-cs-note", cs_reason_id: cancelReason.id }, csLocals)).status, 400);
  assert.equal(
    (await patchOrder(o1.id, { action: "set-cs-note", cs_note: "Catatan terbaru CS", cs_reason_id: cancelReason.id }, csLocals)).status,
    200,
  );
  const o1AfterNote = sqlite
    .prepare("SELECT cs_closing_status, cs_reason_id, cs_note, payment_status, shipping_status FROM orders WHERE id = ?")
    .get(o1.id) as Record<string, unknown>;
  assert.equal(o1AfterNote.cs_closing_status, "closed");
  assert.equal(o1AfterNote.cs_reason_id, closeReason.id, "set-cs-note must not attach contradictory reason");
  assert.equal(o1AfterNote.cs_note, "Catatan terbaru CS");
  assert.equal(o1AfterNote.shipping_status, "pending");

  // B2: set-cs-closing without cs_note preserves the existing note cleanly
  assert.equal((await patchOrder(o1.id, { action: "set-cs-closing", cs_closing_status: "lost" }, csLocals)).status, 200);
  const o1AfterLost = sqlite
    .prepare("SELECT cs_closing_status, cs_reason_id, cs_note FROM orders WHERE id = ?")
    .get(o1.id) as Record<string, unknown>;
  assert.equal(o1AfterLost.cs_closing_status, "lost");
  assert.equal(o1AfterLost.cs_reason_id, null, "switching to lost clears stale closing reason");
  assert.equal(o1AfterLost.cs_note, "Catatan terbaru CS", "omitted cs_note preserves existing note");

  // Restore closing reason on o1 so we can also test bulk cancel clearing stale reason (review A5)
  sqlite.prepare("UPDATE orders SET cs_closing_status = 'closed', cs_reason_id = ? WHERE id = ?").run(closeReason.id, o1.id);
  const bulkCancelRes = await ordersBulkPost({
    request: jsonReq("https://toko.test/api/admin/orders", "POST", { order_ids: [String(o1.id)], status: "cancelled" }),
    locals: ownerLocals,
  } as never);
  assert.equal(bulkCancelRes.status, 200);
  const o1AfterBulkCancel = sqlite.prepare("SELECT shipping_status, cs_reason_id FROM orders WHERE id = ?").get(o1.id) as Record<string, unknown>;
  assert.equal(o1AfterBulkCancel.shipping_status, "cancelled");
  assert.equal(o1AfterBulkCancel.cs_reason_id, null, "bulk cancel clears stale non-cancel cs_reason_id");

  // Cancel o2 with valid cancel reason via single-order PATCH and test filter + soft-deactivate
  assert.equal(
    (await patchOrder(o2.id, { shipping_status: "cancelled", cs_reason_id: cancelReason.id, cs_note: "Buyer keberatan ongkir" }, ownerLocals)).status,
    200,
  );

  // Order list filter by cs_reason_id
  const fCancel = orderListFilter(new URLSearchParams(`cs_reason_id=${cancelReason.id}`));
  assert.equal(fCancel.ok, true);
  if (fCancel.ok) {
    const ids = sqlite
      .prepare(`SELECT id FROM orders WHERE ${fCancel.parts.join(" AND ")}`)
      .all(...(fCancel.params as SqlValue[]))
      .map((r) => (r as { id: number }).id);
    assert.deepEqual(ids, [o2.id]);
  }
  const fBad = orderListFilter(new URLSearchParams("cs_reason_id=abc"));
  assert.equal(fBad.ok, false);

  // Referenced reason is soft-deactivated, unused reason is hard-deleted
  const delReferenced = await deleteOrDeactivateOrderReason(db, cancelReason.id);
  assert.equal(delReferenced.status, "deactivated");
  const delUnused = await deleteOrDeactivateOrderReason(db, lostReason.id);
  assert.equal(delUnused.status, "deleted");
  assert.equal((await listOrderReasons(db, { includeInactive: false })).length, 1);
  assert.equal((await listOrderReasons(db, { includeInactive: true })).length, 2);
});

test("REQ-291: manual order uses server-side pricing/shipping, prevents CS forgery, lands pending, and excludes /admin/manual from LP analytics (M8)", async () => {
  const sqlite = createMigratedSqlite();
  seedStoreAndProduct(sqlite);
  const db = asD1(sqlite);

  // Seed one real LP order on /promo-serum
  await persistOrder(db, {
    submitToken: "tok-lp-order-000001",
    customerName: "Pembeli LP",
    customerPhone: "6281211110001",
    address: "Jl. Sudirman No 1 Jakarta Pusat",
    province: "DKI Jakarta",
    city: "Jakarta Pusat",
    district: "Gambir",
    variantKey: "101",
    quantity: 1,
    shippingCost: 15000,
    paymentMethod: "cod",
    sourcePagePath: "/promo-serum",
  });

  // Advertiser is refused
  const advDeny = await manualOrderGet({
    locals: makeLocals(db, { username: "adv1", role: "advertiser" }),
  } as never);
  assert.equal(advDeny.status, 403);

  // Stub Mengantar fetch for server-side shipping quote
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/order/estimate")) {
      return new Response(
        JSON.stringify({
          data: {
            jne: {
              price: 18000,
              estimate_delivery: "2-3 hari",
              unsupported: false,
              unsupported_cod: false,
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  try {
    // CS Siti submits a manual order attempting to tamper price (1 Rp) and forge CS Budi's id (2)
    const createRes = await manualOrderPost({
      request: new Request("https://toko.test/api/admin/orders/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          submit_token: "manual-tok-server-pricing-01",
          customer_name: "Pembeli WA Manual",
          customer_phone: "081233334444",
          address: "Jl. Kebon Sirih No 88 Jakarta Pusat",
          province: "DKI Jakarta",
          city: "Jakarta Pusat",
          district: "Gambir",
          destination_area_id: "2002",
          variant_id: "101",
          quantity: 2,
          payment_method: "cod",
          courier_code: "jne",
          courier_service: "jne",
          // Tampered fields — MUST be ignored by server:
          unit_price: 1,
          shipping_cost: 0,
          total_amount: 1,
          assigned_whatsapp_id: 2, // CS Budi — MUST be ignored for customer_service Siti!
          cs_note: "Order masuk WA CS Siti",
        }),
      }),
      locals: makeLocals(
        db,
        { username: "cs_siti", role: "customer_service", credentialId: 2 },
        { MENGANTAR_API_KEY: "dev-key", MENGANTAR_BASE_URL: "https://mengantar.stub" },
      ),
    } as never);

    assert.equal(createRes.status, 201);
    const createdJson = (await createRes.json()) as {
      data: {
        id: number;
        order_number: string;
        unit_price: number;
        shipping_cost: number;
        total_amount: number;
        assigned_whatsapp_id: number;
        assigned_cs_name: string;
      };
    };
    assert.equal(createdJson.data.unit_price, 120000);
    assert.equal(createdJson.data.shipping_cost, 18000);
    assert.ok(createdJson.data.total_amount >= 258000, "COD total computed from server price + shipping + fee");
    assert.equal(createdJson.data.assigned_whatsapp_id, 1, "CS cannot forge another CS id; auto-assigned to self");
    assert.equal(createdJson.data.assigned_cs_name, "CS Siti");

    // Verify DB row: pending, no Mengantar dispatch, source_page_path = '/admin/manual'
    const manualRow = sqlite
      .prepare("SELECT shipping_status, provider_order_id, source_page_path, cs_note FROM orders WHERE id = ?")
      .get(createdJson.data.id) as Record<string, unknown>;
    assert.equal(manualRow.shipping_status, "pending");
    assert.equal(manualRow.provider_order_id, null);
    assert.equal(manualRow.source_page_path, SOURCE_PAGE_PATH_MANUAL);
    assert.equal(manualRow.cs_note, "Order masuk WA CS Siti");

    // M8 invariant: /admin/manual NEVER pollutes LP source facets or landingRanking
    const facets = (await sourceFacetStatement(db, "orders").all<{ slug: string; count: number }>()).results ?? [];
    assert.deepEqual(
      facets.map((f) => f.slug),
      ["promo-serum"],
      "manual orders never show up as a landing page slug",
    );

    const today = new Date().toISOString().slice(0, 10);
    const ranking = await landingRanking(db, {
      start: "2020-01-01",
      end: today,
      days: 30,
    });
    assert.equal(
      ranking.data.rows.some((r) => r.slug === "manual"),
      false,
      "landingRanking excludes /admin/manual orders",
    );

    // A10: unlinked CS user (cs_baru, no whatsapp_numbers row) creates an unassigned
    // manual order rather than routing to another CS and losing visibility
    const unlinkedRes = await manualOrderPost({
      request: new Request("https://toko.test/api/admin/orders/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          submit_token: "manual-tok-unlinked-cs-02",
          customer_name: "Pembeli CS Baru",
          customer_phone: "081244445555",
          address: "Jl. Thamrin No 10 Jakarta Pusat",
          province: "DKI Jakarta",
          city: "Jakarta Pusat",
          district: "Gambir",
          destination_area_id: "2002",
          variant_id: "101",
          quantity: 1,
          payment_method: "cod",
          courier_code: "jne",
          courier_service: "jne",
        }),
      }),
      locals: makeLocals(
        db,
        { username: "cs_baru", role: "customer_service", credentialId: 4 },
        { MENGANTAR_API_KEY: "dev-key", MENGANTAR_BASE_URL: "https://mengantar.stub" },
      ),
    } as never);
    assert.equal(unlinkedRes.status, 201);
    const unlinkedJson = (await unlinkedRes.json()) as {
      data: { id: number; assigned_whatsapp_id: number | null };
    };
    assert.equal(unlinkedJson.data.assigned_whatsapp_id, null, "unlinked CS leaves order unassigned (visible under REQ-287)");

    // Explicit __manual__ filter selects ONLY manual orders; __none__ excludes them (review A9)
    const manualPred = sourceSlugPredicate(SOURCE_SLUG_MANUAL_FILTER);
    assert.ok(manualPred);
    const manualIds = sqlite
      .prepare(`SELECT id FROM orders WHERE ${manualPred.sql} ORDER BY id ASC`)
      .all(...(manualPred.params as SqlValue[]))
      .map((r) => (r as { id: number }).id);
    assert.deepEqual(manualIds, [createdJson.data.id, unlinkedJson.data.id]);

    const nonePred = sourceSlugPredicate(SOURCE_SLUG_NONE_FILTER);
    assert.ok(nonePred);
    const noneIds = sqlite
      .prepare(`SELECT id FROM orders WHERE ${nonePred.sql}`)
      .all(...(nonePred.params as SqlValue[]))
      .map((r) => (r as { id: number }).id);
    assert.deepEqual(noneIds, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
