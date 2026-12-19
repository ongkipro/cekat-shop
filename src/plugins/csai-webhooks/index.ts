/**
 * First-party Csai Outbound Webhooks plugin (PRD A50, REQ-295, ADR-028).
 *
 * Delivers signed at-least-once JSON lifecycle events to an HTTPS endpoint
 * configured by Owner/Admin. When inactive, zero tables or hooks execute.
 */
import type { Plugin } from "../registry.ts";
import {
  drainCsaiAbandonedCaptures,
  drainPendingCsaiDeliveries,
  emitCsaiOrderCreated,
  emitCsaiOrderLifecycleEvent,
  getCsaiWebhookConfig,
} from "./sync.ts";

export const csaiWebhooksPlugin: Plugin = {
  id: "csai-webhooks",
  name: "Csai Outbound Webhooks",
  description:
    "Kirim event order, abandoned lead (setelah grace period), pembayaran, pengiriman, pembatalan, dan perubahan CS closing bertanda tangan HMAC-SHA256 ke Csai.",
  settingsHref: "/admin/settings/plugins/csai-webhooks",
  schema: [
    [
      `CREATE TABLE IF NOT EXISTS plugin_csai_webhook_deliveries (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         unique_id TEXT NOT NULL UNIQUE,
         event_type TEXT NOT NULL,
         order_id INTEGER NOT NULL,
         payload_json TEXT NOT NULL,
         status TEXT NOT NULL DEFAULT 'pending',
         attempts INTEGER NOT NULL DEFAULT 0,
         next_retry_at TEXT,
         last_status_code INTEGER,
         last_error TEXT,
         delivered_at TEXT,
         created_at TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS plugin_csai_wh_pending_idx
         ON plugin_csai_webhook_deliveries (status, next_retry_at, created_at)`,
      `CREATE INDEX IF NOT EXISTS plugin_csai_wh_order_event_idx
         ON plugin_csai_webhook_deliveries (order_id, event_type)`,
    ],
  ],
  uninstall: ["DROP TABLE IF EXISTS plugin_csai_webhook_deliveries"],
  async onOrderCreated({ database, settings }, orderId) {
    const config = getCsaiWebhookConfig(settings);
    return config ? emitCsaiOrderCreated(database, config, orderId) : false;
  },
  async onOrderEvent({ database, settings }, event) {
    const config = getCsaiWebhookConfig(settings);
    return config ? emitCsaiOrderLifecycleEvent(database, config, event) : false;
  },
  async onCron({ database, settings }, now) {
    const config = getCsaiWebhookConfig(settings);
    if (!config) return 0;
    const retried = await drainPendingCsaiDeliveries(database, config, now);
    const abandoned = await drainCsaiAbandonedCaptures(database, config, now);
    return retried + abandoned;
  },
};
