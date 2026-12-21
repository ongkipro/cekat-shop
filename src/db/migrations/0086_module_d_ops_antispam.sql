-- PRD A49 (Module D — CS Daily Operations & Anti-Spam Guard):
--   REQ-293: Configurable phone blocklist (`blocked_phones`) and checkout anti-spam settings on `stores`.
--   REQ-292: Structured close/cancel/lost reasons (`order_reasons`) and order-level `cs_reason_id` / `cs_note`.

CREATE TABLE IF NOT EXISTS `blocked_phones` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `phone_normalized` text NOT NULL,
  `reason` text NOT NULL DEFAULT '',
  `blocked_by` text NOT NULL DEFAULT '',
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `blocked_phones_phone_unique` ON `blocked_phones` (`phone_normalized`);--> statement-breakpoint

ALTER TABLE `stores` ADD `checkout_min_address_chars` integer NOT NULL DEFAULT 10;--> statement-breakpoint
ALTER TABLE `stores` ADD `checkout_rate_limit_max` integer NOT NULL DEFAULT 10;--> statement-breakpoint
ALTER TABLE `stores` ADD `checkout_rate_limit_window_min` integer NOT NULL DEFAULT 1;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `order_reasons` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `label` text NOT NULL,
  `category` text NOT NULL,
  `sort_order` integer NOT NULL DEFAULT 0,
  `is_active` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `order_reasons_cat_label_unique` ON `order_reasons` (`category`, `label`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `order_reasons_cat_active_idx` ON `order_reasons` (`category`, `is_active`, `sort_order`);--> statement-breakpoint

ALTER TABLE `orders` ADD `cs_reason_id` integer;--> statement-breakpoint
ALTER TABLE `orders` ADD `cs_note` text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `orders_cs_reason_idx` ON `orders` (`cs_reason_id`);
