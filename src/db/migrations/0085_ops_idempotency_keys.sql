-- Idempotency ledger for server-to-server Operations API write mutations
-- (PRD A50, REQ-297). Scoped per (api_key_id, operation, idempotency_key)
-- with 48h retention (24h+ guaranteed) and indexed expiry purge in cron.
CREATE TABLE IF NOT EXISTS `ops_idempotency_keys` (
  `api_key_id` integer NOT NULL REFERENCES `developer_api_keys`(`id`) ON DELETE CASCADE,
  `operation` text NOT NULL,
  `idempotency_key` text NOT NULL,
  `request_hash` text NOT NULL,
  `response_status` integer NOT NULL,
  `response_body` text NOT NULL,
  `created_at` text NOT NULL,
  `expires_at` text NOT NULL,
  PRIMARY KEY (`api_key_id`, `operation`, `idempotency_key`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ops_idempotency_keys_expires_idx` ON `ops_idempotency_keys` (`expires_at`);
