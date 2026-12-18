-- The normalized request hostname that originated the order or abandoned lead
-- (PRD A48, REQ-290). Enables source-host reporting and allows admin CRM buyer
-- links to stay on an active custom domain without breaking single-Pixel CAPI.
ALTER TABLE `orders` ADD COLUMN `source_host` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `orders_source_host_idx` ON `orders` (`source_host`);
