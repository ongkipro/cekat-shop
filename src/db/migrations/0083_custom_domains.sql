-- Anti-Spy multi-domain landing page registry inside single-install D1
-- (PRD A48, REQ-288, REQ-289, ADR-038). Attaching custom hostnames to the
-- Cloudflare Worker stays an install-repo / Cloudflare step; product
-- wrangler.jsonc remains a zero-id template.
CREATE TABLE IF NOT EXISTS `custom_domains` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `hostname` text NOT NULL UNIQUE,
  `mode` text DEFAULT 'lp_only' NOT NULL CHECK (`mode` IN ('lp_only', 'full_store')),
  `root_landing_page_id` text REFERENCES `landing_pages`(`id`) ON DELETE SET NULL,
  `is_active` integer DEFAULT 1 NOT NULL CHECK (`is_active` IN (0, 1)),
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `landing_pages` ADD COLUMN `custom_domain_id` integer REFERENCES `custom_domains`(`id`) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `landing_pages_custom_domain_idx` ON `landing_pages` (`custom_domain_id`);
