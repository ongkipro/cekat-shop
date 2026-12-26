import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { evaluateLpOnlyAccess } from "./custom-domains.ts";
import {
  MIDDLE_PAYMENT_HANDOFF_TTL_MS,
  parseMiddlePaymentHandoff,
  visibleMiddlePaymentOptions,
} from "./form-middle-payment.ts";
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
const { POST: submitMiddlePost } = await import("../pages/api/submit-middle-order.ts");
resolver.deregister();

type Option = {
  code: string;
  payment_method: string;
  name: string;
  is_active?: boolean;
};

const options: Option[] = [
  { code: "cod", payment_method: "cod", name: "COD", is_active: true },
  { code: "MANUAL_1", payment_method: "manual_transfer", name: "Transfer BCA", is_active: true },
  { code: "BCAVA", payment_method: "bank_transfer", name: "BCA Virtual Account", is_active: true },
  { code: "QRIS", payment_method: "qris", name: "QRIS", is_active: true },
  { code: "MANDIRIVA", payment_method: "bank_transfer", name: "Mandiri VA", is_active: false },
];

test("middle LP hides COD and keeps only active non-COD methods (manual transfer, VA, QRIS)", () => {
  assert.deepEqual(
    visibleMiddlePaymentOptions(options),
    [
      { code: "MANUAL_1", payment_method: "manual_transfer", name: "Transfer BCA", is_active: true },
      { code: "BCAVA", payment_method: "bank_transfer", name: "BCA Virtual Account", is_active: true },
      { code: "QRIS", payment_method: "qris", name: "QRIS", is_active: true },
    ],
  );
});

test("middle LP excludes inactive, omitted is_active, uppercase COD, and unknown payment methods (fail-closed)", () => {
  assert.deepEqual(
    visibleMiddlePaymentOptions([
      { code: "COD_UPPER", payment_method: "COD", name: "COD Upper", is_active: true },
      { code: "CASH", payment_method: "cash", name: "Cash", is_active: true },
      { code: "QRIS_OFF", payment_method: "qris", name: "QRIS", is_active: false },
      { code: "QRIS_UNSET", payment_method: "qris", name: "QRIS Unset" },
      { code: "MANUAL_1", payment_method: "manual_transfer", name: "Transfer BCA", is_active: true },
    ]),
    [{ code: "MANUAL_1", payment_method: "manual_transfer", name: "Transfer BCA", is_active: true }],
  );
});

test("middle LP returns empty when only COD is available", () => {
  assert.deepEqual(
    visibleMiddlePaymentOptions([options[0]]),
    [],
  );
});

test("middle LP places submit panel directly below payment options and before summary, while full form keeps submit inside summary", () => {
  const middleSrc = readFileSync(
    new URL("../components/storefront/forms/FormMiddleContent.astro", import.meta.url),
    "utf8",
  );
  const paymentIdx = middleSrc.indexOf("data-middle-payment-method-block");
  const submitIdx = middleSrc.indexOf('class="submit-panel');
  const summaryIdx = middleSrc.indexOf('class="form-block summary-block"');
  assert.ok(paymentIdx > 0 && submitIdx > paymentIdx && summaryIdx > submitIdx);
  assert.match(middleSrc, /name="payment_method" value="" data-middle-payment-method/);
  assert.match(middleSrc, /class="submit-main-label">Lanjut ke Pembayaran</);

  const hybridSrc = readFileSync(
    new URL("../components/storefront/forms/FormHybridContent.astro", import.meta.url),
    "utf8",
  );
  const hybridSummaryIdx = hybridSrc.indexOf('class="form-block summary-block"');
  const hybridSubmitIdx = hybridSrc.indexOf('class="submit-panel"');
  assert.ok(hybridSummaryIdx > 0 && hybridSubmitIdx > hybridSummaryIdx);

  const middleScriptSrc = readFileSync(
    new URL("../scripts/form-middle.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(middleScriptSrc, /FALLBACK_MIDDLE_COD_OPTION/);
  assert.doesNotMatch(middleScriptSrc, /\/api\/submit-middle-order/);
  assert.match(middleScriptSrc, /if \(!paymentOptionsLoaded\)/);
  assert.match(middleScriptSrc, /!isAllowedMiddlePaymentMethod\(selectedMiddlePayment\.payment_method\)/);
});

test("middle LP payment handoff enforces finite timestamp, non-negative 15-minute TTL, and productSlug match", () => {
  const now = 1_700_000_000_000;
  const base = {
    productSlug: "serum-uji",
    customerName: "Budi Santoso",
    customerPhone: "6281234567890",
    address: "Jl. Mawar No 10 Jakarta",
    paymentMethod: "qris",
    paymentChannel: "QRIS",
    sellerBankAccountId: null,
    createdAt: now - 60_000,
  };

  const ok = parseMiddlePaymentHandoff(JSON.stringify(base), "serum-uji", now);
  assert.ok(ok);
  assert.equal(ok.paymentMethod, "qris");
  assert.equal(ok.paymentChannel, "QRIS");

  // Expired (> 15 minutes) rejected
  assert.equal(
    parseMiddlePaymentHandoff(
      JSON.stringify({ ...base, createdAt: now - MIDDLE_PAYMENT_HANDOFF_TTL_MS - 1 }),
      "serum-uji",
      now,
    ),
    null,
  );

  // Future timestamp (age < 0) rejected
  assert.equal(
    parseMiddlePaymentHandoff(
      JSON.stringify({ ...base, createdAt: now + 5_000 }),
      "serum-uji",
      now,
    ),
    null,
  );

  // Non-numeric / non-finite / mismatched productSlug / disallowed paymentMethod / malformed JSON rejected
  assert.equal(
    parseMiddlePaymentHandoff(JSON.stringify({ ...base, createdAt: "2026-12-25" }), "serum-uji", now),
    null,
  );
  assert.equal(
    parseMiddlePaymentHandoff(JSON.stringify({ ...base, productSlug: "produk-lain" }), "serum-uji", now),
    null,
  );
  assert.equal(
    parseMiddlePaymentHandoff(JSON.stringify({ ...base, paymentMethod: "cod" }), "serum-uji", now),
    null,
  );
  assert.equal(
    parseMiddlePaymentHandoff(JSON.stringify({ ...base, paymentMethod: "COD" }), "serum-uji", now),
    null,
  );
  assert.equal(
    parseMiddlePaymentHandoff(JSON.stringify({ ...base, paymentMethod: "cash" }), "serum-uji", now),
    null,
  );
  assert.equal(parseMiddlePaymentHandoff("{bad-json", "serum-uji", now), null);
});

test("Anti-Spy lp_only domains allow /full-form handoff while full-form.astro enforces domain product isolation", () => {
  const allowed = new Set(["promo-serum"]);
  assert.deepEqual(evaluateLpOnlyAccess("/full-form", allowed, null), { action: "allow" });
  assert.deepEqual(evaluateLpOnlyAccess("/full-form/", allowed, null), { action: "allow" });
  assert.deepEqual(evaluateLpOnlyAccess("/produk", allowed, null), { action: "deny" });

  const src = readFileSync(new URL("../pages/full-form.astro", import.meta.url), "utf8");
  assert.match(src, /customDomain\?\.mode === 'lp_only'/);
  assert.match(src, /allowedProductIds\.has/);
});

test("POST /api/submit-middle-order enforces stores.is_cod_enabled = 0 server-side with 422 COD_DISABLED", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
    for (const sql of splitMigrationStatements(readFileSync(new URL(name, dir), "utf8"))) {
      sqlite.exec(sql);
    }
  }
  sqlite.exec(`
    INSERT INTO stores (id, name, slug, is_cod_enabled, created_at)
    VALUES (1, 'Toko No COD', 'toko-no-cod', 0, '2026-01-01');
    INSERT INTO products (id, store_id, title, slug, is_active, created_at)
    VALUES (1, 1, 'Serum', 'serum', 1, '2026-01-01');
    INSERT INTO product_variants (id, product_id, title, sku, price, weight_grams)
    VALUES (10, 1, '30 ml', 'SRM-30', 120000, 250);
  `);

  const db = {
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
          return { success: true, meta: { changes: Number(info.changes) } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  const res = await submitMiddlePost({
    request: new Request("https://toko.test/api/submit-middle-order", {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": "1.2.3.4" },
      body: JSON.stringify({
        submit_token: "middle-cod-disabled-test-001",
        customer_name: "Pembeli Uji",
        customer_phone: "081234567890",
        address: "Jl. Sudirman Raya Nomor 123 Jakarta Pusat",
        variant_id: "10",
        quantity: 1,
      }),
    }),
    locals: { runtimeEnv: { OMS_DB: db } },
  } as never);
  assert.equal(res.status, 422);
  const body = (await res.json()) as { code?: string };
  assert.equal(body.code, "COD_DISABLED");
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n, 0);
});

test("POST /api/submit-middle-order fails closed with 503 DATABASE_UNAVAILABLE when stores.is_cod_enabled query errors or returns no store row", async () => {
  const makeRequest = (token: string) =>
    new Request("https://toko.test/api/submit-middle-order", {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": "1.2.3.5" },
      body: JSON.stringify({
        submit_token: token,
        customer_name: "Pembeli Uji",
        customer_phone: "081234567891",
        address: "Jl. Sudirman Raya Nomor 123 Jakarta Pusat",
        variant_id: "10",
        quantity: 1,
      }),
    });

  // Case 1: query rejects (transient D1 read failure) -> must fail closed, never persist COD
  let orderWrites = 0;
  const failingDb = {
    prepare(sql: string) {
      const stmt = {
        bind() {
          return stmt;
        },
        async first() {
          if (sql.includes("SELECT is_cod_enabled FROM stores")) {
            throw new Error("D1 read timeout");
          }
          return null;
        },
        async all() {
          return { results: [] };
        },
        async run() {
          if (sql.includes("INSERT INTO orders")) orderWrites += 1;
          return { success: true, meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  const failRes = await submitMiddlePost({
    request: makeRequest("middle-cod-failclosed-err-001"),
    locals: { runtimeEnv: { OMS_DB: failingDb } },
  } as never);
  assert.equal(failRes.status, 503);
  const failBody = (await failRes.json()) as { code?: string };
  assert.equal(failBody.code, "DATABASE_UNAVAILABLE");
  assert.equal(orderWrites, 0);

  // Case 2: stores query returns null (no store row) -> must also fail closed
  const emptyStoreDb = {
    prepare(sql: string) {
      const stmt = {
        bind() {
          return stmt;
        },
        async first() {
          return null;
        },
        async all() {
          return { results: [] };
        },
        async run() {
          if (sql.includes("INSERT INTO orders")) orderWrites += 1;
          return { success: true, meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  const emptyRes = await submitMiddlePost({
    request: makeRequest("middle-cod-failclosed-null-002"),
    locals: { runtimeEnv: { OMS_DB: emptyStoreDb } },
  } as never);
  assert.equal(emptyRes.status, 503);
  const emptyBody = (await emptyRes.json()) as { code?: string };
  assert.equal(emptyBody.code, "DATABASE_UNAVAILABLE");
  assert.equal(orderWrites, 0);
});
