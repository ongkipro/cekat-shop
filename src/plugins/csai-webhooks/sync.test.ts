import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { splitMigrationStatements } from "../../lib/schema-version.ts";
import { applyOpsOrderCsClosing } from "../../lib/ops-cs-closing.ts";
import { hashApiKeySecret } from "../../lib/developer-api-keys.ts";
import {
  activatePlugin,
  deactivatePlugin,
  dispatchOrderEvent,
  runPluginCron,
  savePluginSettings,
  scheduleOrderCreated,
} from "../registry.ts";
import {
  signCsaiWebhookBody,
  validateWebhookEndpointUrl,
  verifyCsaiWebhookSignature,
} from "./sign.ts";
import {
  drainCsaiAbandonedCaptures,
  drainPendingCsaiDeliveries,
  emitCsaiOrderCreated,
  getCsaiWebhookConfig,
} from "./sync.ts";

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
const { GET: pluginGet, PUT: pluginPut } = await import("../../pages/api/admin/plugins/csai-webhooks.ts");
const { PATCH: adminOrderPatch } = await import("../../pages/api/admin/orders/[id].ts");
resolver.deregister();

function createTestStore() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const dir = new URL("../../db/migrations/", import.meta.url);
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const sql of splitMigrationStatements(readFileSync(new URL(name, dir), "utf8"))) {
      sqlite.exec(sql);
    }
  }
  sqlite.exec(`
    INSERT INTO stores (id, name, slug, created_at) VALUES (1, 'Toko', 'toko', '2026-12-01T00:00:00.000Z');
    INSERT INTO products (id, store_id, title, slug, created_at) VALUES (1, 1, 'Serum', 'serum', '2026-12-01T00:00:00.000Z');
    INSERT INTO product_variants (id, product_id, title, sku, price, weight_grams) VALUES (1, 1, '30ml', 'SRM-30', 150000, 200);
  `);

  const database = {
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first() {
          return (sqlite.prepare(sql).get(...(bound as never[])) as unknown) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...(bound as never[])) };
        },
        async run() {
          const statement = sqlite.prepare(sql);
          if (statement.columns().length) {
            const results = statement.all(...(bound as never[]));
            return { success: true, results, meta: { changes: results.length } };
          }
          const info = statement.run(...(bound as never[]));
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
        const out = [];
        for (const s of statements) out.push(await s.run());
        sqlite.exec("COMMIT");
        return out;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;

  return { sqlite, database };
}

test("SSRF validator refuses non-HTTPS, private, loopback, metadata, and IPv6 endpoints; HMAC signing verifies cleanly", async () => {
  const rejected = [
    "http://hooks.csai.example/v1/webhook",
    "https://user:pass@hooks.csai.example/v1/webhook",
    "https://localhost/webhook",
    "https://api.localhost/webhook",
    "https://service.local/webhook",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://foo.metadata.goog/v1/",
    "https://.example.com/webhook",
    "https://192.88.99.1/webhook",
    "https://127.0.0.1/webhook",
    "https://10.0.0.5/webhook",
    "https://172.16.0.1/webhook",
    "https://192.168.1.10/webhook",
    "https://169.254.169.254/latest/meta-data/",
    "https://100.64.0.1/webhook",
    "https://[::1]/webhook",
    "https://[::ffff:127.0.0.1]/webhook",
    "https://hooks.csai.example:8080/webhook",
    "https://intranet/webhook",
  ];
  for (const url of rejected) {
    assert.equal(validateWebhookEndpointUrl(url).ok, false, `must refuse ${url}`);
  }

  const ok = validateWebhookEndpointUrl("https://hooks.csai.example/v1/adsbook");
  assert.equal(ok.ok, true);

  const secret = "csai-signing-secret-1234567890";
  const ts = "1766000000";
  const body = JSON.stringify({ event: "order.created", unique_id: "order.created:1" });
  const sig = await signCsaiWebhookBody(secret, ts, body);
  assert.match(sig, /^sha256=[a-f0-9]{64}$/);
  assert.equal(await verifyCsaiWebhookSignature(secret, ts, body, sig), true);
  assert.equal(await verifyCsaiWebhookSignature(secret, ts, `${body} `, sig), false);
  assert.equal(await verifyCsaiWebhookSignature("wrong-secret-000000", ts, body, sig), false);
});

test("REQ-295: inactive plugin sends nothing; order.created carries signed payload + cs_assignment; converted abandoned lead NEVER emits abandoned.captured; backoff retries succeed", async (t) => {
  const { sqlite, database } = createTestStore();
  t.after(() => sqlite.close());

  const captured: Array<{ url: string; headers: Headers; body: string; json: Record<string, any>; redirect?: RequestRedirect }> = [];
  const secret = "csai-test-secret-0123456789";
  const url = "https://hooks.csai.example/v1/adsbook";
  const config = getCsaiWebhookConfig({
    webhook_url: url,
    webhook_secret: secret,
    abandoned_grace_minutes: 20,
  })!;

  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  // 1. Inactive plugin: zero calls even when scheduleOrderCreated runs
  let globalFetchCalls = 0;
  globalThis.fetch = (async () => {
    globalFetchCalls += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  scheduleOrderCreated(database, 1, { runtimeEnv: { OMS_DB: database } } as never);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(globalFetchCalls, 0);

  // 2. Activate and configure plugin
  await activatePlugin(database, "csai-webhooks");
  await savePluginSettings(database, "csai-webhooks", {
    webhook_url: url,
    webhook_secret: secret,
    abandoned_grace_minutes: 20,
  });

  // Seed 3 rows at 10:00Z:
  // - Order 1: real order with CS assignment + source_host + UTM
  // - Order 2: abandoned lead that converts at 10:05Z -> becomes real order (emits order.created, MUST NEVER emit abandoned.captured at 10:25Z!)
  // - Order 3: abandoned lead that stays abandoned at 10:25Z -> MUST emit abandoned.captured once!
  sqlite.exec(`
    INSERT INTO orders (id, order_number, store_id, customer_name, customer_phone, address, province, city, district,
      total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at,
      source_page_path, source_host, ad_click_ids, assigned_cs_name, assigned_whatsapp_phone)
    VALUES
      (1, 'INV-WH-1', 1, 'Siti', '62811000001', 'Jl Kenanga 1', 'ID-JK', 'Jakarta', 'Tebet',
        165000, 15000, 'cod', 'unpaid', 'pending', '2026-12-18T10:00:00.000Z',
        '/lp-serum', 'promo.csai.test', '{"utm_source":"meta","utm_campaign":"dec"}', 'CS Rani', '6281234567890'),
      (2, 'ABN-WH-2', 1, 'Budi', '62811000002', 'Jl Mawar 2', 'ID-JK', 'Jakarta', 'Tebet',
        165000, 15000, 'cod', 'unpaid', 'abandoned', '2026-12-18T10:00:00.000Z',
        '/lp-serum', 'promo.csai.test', NULL, 'CS Rani', '6281234567890'),
      (3, 'ABN-WH-3', 1, 'Dewi', '62811000003', 'Jl Melati 3', 'ID-JK', 'Jakarta', 'Tebet',
        150000, 0, 'cod', 'unpaid', 'abandoned', '2026-12-18T10:00:00.000Z',
        '/lp-serum', 'promo.csai.test', NULL, 'CS Budi', '6289876543210');
    INSERT INTO order_items (order_id, variant_id, quantity, unit_price, weight_grams) VALUES
      (1, 1, 1, 150000, 200),
      (2, 1, 1, 150000, 200),
      (3, 1, 1, 150000, 200);
  `);

  const okFetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const rawBody = String(init?.body ?? "");
    captured.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: rawBody,
      json: JSON.parse(rawBody),
      redirect: init?.redirect,
    });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  // Emit order.created for Order 1
  const sent1 = await emitCsaiOrderCreated(
    database,
    config,
    1,
    new Date("2026-12-18T10:00:05.000Z"),
    okFetcher,
  );
  assert.equal(sent1, true);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].redirect, "manual", "SSRF redirect guard must stay manual");
  assert.equal(captured[0].headers.get("x-adsbook-delivery-id"), "order.created:1");
  assert.equal(captured[0].headers.get("x-adsbook-event"), "order.created");
  assert.equal(
    await verifyCsaiWebhookSignature(
      secret,
      captured[0].headers.get("x-adsbook-timestamp") ?? "",
      captured[0].body,
      captured[0].headers.get("x-adsbook-signature") ?? "",
    ),
    true,
  );
  assert.equal(captured[0].json.cs_assignment.assigned_whatsapp_phone, "6281234567890");
  assert.equal(captured[0].json.attribution.source_host, "promo.csai.test");
  assert.equal(captured[0].json.attribution.utm.campaign, "dec");

  // At 10:05Z (5m < 20m grace): cron emits ZERO abandoned.captured
  assert.equal(
    await drainCsaiAbandonedCaptures(database, config, new Date("2026-12-18T10:05:00.000Z"), okFetcher),
    0,
  );

  // Order 2 converts to normal order within 5 minutes and emits order.created
  sqlite.exec("UPDATE orders SET order_number = 'INV-WH-2', shipping_status = 'pending' WHERE id = 2");
  assert.equal(
    await emitCsaiOrderCreated(database, config, 2, new Date("2026-12-18T10:05:10.000Z"), okFetcher),
    true,
  );

  // At 10:25Z (25m > 20m grace): ONLY Order 3 emits abandoned.captured; Order 2 NEVER does!
  const abnSent = await drainCsaiAbandonedCaptures(
    database,
    config,
    new Date("2026-12-18T10:25:00.000Z"),
    okFetcher,
  );
  assert.equal(abnSent, 1);
  const abnEvents = captured.filter((c) => c.json.event === "abandoned.captured");
  assert.equal(abnEvents.length, 1);
  assert.equal(abnEvents[0].json.order_id, 3);
  assert.equal(abnEvents[0].json.unique_id, "abandoned.captured:3");

  // Running cron again does not duplicate abandoned.captured
  assert.equal(
    await drainCsaiAbandonedCaptures(database, config, new Date("2026-12-18T10:30:00.000Z"), okFetcher),
    0,
  );

  // 3. Failed delivery retries with exponential backoff in onCron
  let attemptCount = 0;
  const flakyFetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    attemptCount += 1;
    if (attemptCount === 1) return new Response("upstream down", { status: 503 });
    captured.push({
      url: url,
      headers: new Headers(init?.headers),
      body: String(init?.body ?? ""),
      json: JSON.parse(String(init?.body ?? "{}")),
    });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  // Insert Order 4 and fail initial push at 11:00Z
  sqlite.exec(`
    INSERT INTO orders (id, order_number, store_id, customer_name, customer_phone, address, province, city, district,
      total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at)
    VALUES (4, 'INV-WH-4', 1, 'Ali', '62811000004', 'Jl Duku 4', 'ID-JK', 'Jakarta', 'Tebet',
      150000, 0, 'cod', 'unpaid', 'pending', '2026-12-18T11:00:00.000Z');
    INSERT INTO order_items (order_id, variant_id, quantity, unit_price, weight_grams) VALUES (4, 1, 1, 150000, 200);
  `);
  assert.equal(
    await emitCsaiOrderCreated(database, config, 4, new Date("2026-12-18T11:00:00.000Z"), flakyFetcher),
    false,
  );
  // Before backoff expires (11:01Z, backoff is 2m): 0 retries
  assert.equal(
    await drainPendingCsaiDeliveries(database, config, new Date("2026-12-18T11:01:00.000Z"), flakyFetcher),
    0,
  );
  // After backoff expires (11:03Z): retries and succeeds!
  assert.equal(
    await drainPendingCsaiDeliveries(database, config, new Date("2026-12-18T11:03:00.000Z"), flakyFetcher),
    1,
  );
  const row4 = sqlite
    .prepare("SELECT status, attempts, last_status_code, payload_json FROM plugin_csai_webhook_deliveries WHERE unique_id = 'order.created:4'")
    .get() as { status: string; attempts: number; last_status_code: number; payload_json: string };
  assert.deepEqual(
    { ...row4 },
    { status: "delivered", attempts: 2, last_status_code: 200, payload_json: "{}" },
    "terminal delivered row scrubs buyer PII from payload_json",
  );

  // R3 Important #6 regression: late abandoned row sharing phone with an already-converted order NEVER emits abandoned.captured
  sqlite.exec(`
    INSERT INTO orders (id, order_number, store_id, customer_name, customer_phone, address, province, city, district,
      total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at)
    VALUES (5, 'ABN-LATE-5', 1, 'Siti Duplicate', '62811000001', 'Jl Kenanga 1', 'ID-JK', 'Jakarta', 'Tebet',
      165000, 15000, 'cod', 'unpaid', 'abandoned', '2026-12-18T10:01:00.000Z');
  `);
  assert.equal(
    await drainCsaiAbandonedCaptures(database, config, new Date("2026-12-18T11:30:00.000Z"), okFetcher),
    0,
    "abandoned lead whose phone already placed Order 1 must never emit abandoned.captured",
  );

  // Deactivated plugin runs zero cron hooks
  await deactivatePlugin(database, "csai-webhooks");
  assert.deepEqual(await runPluginCron(database, {}, new Date("2026-12-18T12:00:00.000Z")), {});
});

test("REQ-295 echo prevention & admin API RBAC: REQ-297 emits changed_by='integration', admin UI emits changed_by='operator', secret stays write-only", async (t) => {
  const { sqlite, database } = createTestStore();
  t.after(() => sqlite.close());

  await activatePlugin(database, "csai-webhooks");

  const secret = "super-secret-signing-token-9999";
  const endpoint = "https://hooks.csai.example/v1/events/tok_1234567890ab";
  const callPluginApi = (method: "GET" | "PUT", role: string, body?: unknown) =>
    (method === "GET" ? pluginGet : pluginPut)({
      request: new Request("https://store.test/api/admin/plugins/csai-webhooks", {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      locals: { admin: { username: `u_${role}`, role }, runtimeEnv: { OMS_DB: database } },
    } as never);

  // Advertiser & CS refused (403)
  assert.equal((await callPluginApi("GET", "advertiser")).status, 403);
  assert.equal((await callPluginApi("PUT", "customer_service", { action: "save" })).status, 403);

  // Owner/Admin rejected on private URL (SSRF)
  const ssrfRes = await callPluginApi("PUT", "admin", {
    action: "save",
    webhook_url: "http://169.254.169.254/latest/meta-data",
    webhook_secret: secret,
  });
  assert.equal(ssrfRes.status, 400);

  // Admin saves valid HTTPS URL + secret + 25m grace period; secret NEVER leaked in response
  const saveRes = await callPluginApi("PUT", "admin", {
    action: "save",
    webhook_url: endpoint,
    webhook_secret: secret,
    abandoned_grace_minutes: 25,
  });
  assert.equal(saveRes.status, 200);
  const saveText = await saveRes.text();
  assert.equal(saveText.includes(secret), false, "signing secret must never leave the server");
  const saveJson = JSON.parse(saveText);
  assert.equal(saveJson.data.csai_webhooks.configured, true);
  assert.equal(saveJson.data.csai_webhooks.abandoned_grace_minutes, 25);

  const getRes = await callPluginApi("GET", "owner");
  const getText = await getRes.text();
  assert.equal(getText.includes(secret), false);

  // Seed order + API key and capture webhook payloads via global fetch + waitUntil promise queue
  sqlite.exec(`
    INSERT INTO orders (id, order_number, store_id, customer_name, customer_phone, address, province, city, district,
      total_amount, shipping_cost, payment_method, payment_status, shipping_status, created_at)
    VALUES (10, 'INV-ECHO-10', 1, 'Dina', '62811000010', 'Jl Echo 10', 'ID-JK', 'Jakarta', 'Tebet',
      150000, 0, 'cod', 'unpaid', 'pending', '2026-12-18T10:00:00.000Z');
    INSERT INTO order_items (order_id, variant_id, quantity, unit_price, weight_grams) VALUES (10, 1, 1, 150000, 200);
  `);
  sqlite
    .prepare(
      `INSERT INTO developer_api_keys (id, name, key_hash, key_preview, created_by, created_at, scopes, rate_limit_per_minute, daily_quota)
       VALUES (1, 'csai', ?, 'x', 'owner', '2026-01-01', 'ops:orders:read,ops:orders:write', 600, 100000)`,
    )
    .run(await hashApiKeySecret("k"));

  const events: Array<Record<string, any>> = [];
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    events.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  const pendingTasks: Promise<unknown>[] = [];
  const cfContext = { waitUntil: (p: Promise<unknown>) => pendingTasks.push(p) };

  // 1. REQ-297 integration write -> changed_by: "integration"
  const opsRes = await applyOpsOrderCsClosing({
    database,
    apiKeyId: 1,
    pii: false,
    orderNumber: "INV-ECHO-10",
    idempotencyKeyHeader: "csai-echo-1",
    body: { cs_closing_status: "closed" },
    locals: { runtimeEnv: { OMS_DB: database }, cfContext } as never,
  });
  assert.equal(opsRes.ok, true);
  assert.equal(opsRes.replayed, false);
  await Promise.all(pendingTasks.splice(0));

  // 2. Admin UI operator click -> changed_by: "operator"
  const adminRes = await adminOrderPatch({
    params: { id: "10" },
    request: new Request("https://store.test/api/admin/orders/10", {
      method: "PATCH",
      body: JSON.stringify({ action: "set-cs-closing", cs_closing_status: "open" }),
    }),
    locals: {
      admin: { username: "owner1", role: "owner" },
      runtimeEnv: { OMS_DB: database },
      cfContext,
    },
  } as never);
  assert.equal(adminRes.status, 200);
  await Promise.all(pendingTasks.splice(0));

  // 3. Payment received event via dispatchOrderEvent
  await dispatchOrderEvent(database, { type: "payment.received", orderId: 10 }, {});

  const closingEvents = events.filter((e) => e.event === "order.cs_closing_changed");
  assert.equal(closingEvents.length, 2);
  assert.equal(closingEvents[0].changed_by, "integration");
  assert.equal(closingEvents[0].cs.closing_status, "closed");
  assert.equal(closingEvents[1].changed_by, "operator");
  assert.equal(closingEvents[1].cs.closing_status, "open");
  assert.equal(events.some((e) => e.event === "payment.received"), true);
});
