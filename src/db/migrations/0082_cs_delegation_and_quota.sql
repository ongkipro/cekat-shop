-- Per-product CS delegation, WIB daily lead quota, backup fallback, and
-- order CS assignment (PRD A48, REQ-283..REQ-287, ADR-037).
ALTER TABLE `whatsapp_numbers` ADD COLUMN `admin_credential_id` integer REFERENCES `admin_credentials`(`id`) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE `whatsapp_numbers` ADD COLUMN `daily_lead_limit` integer DEFAULT 0 NOT NULL CHECK (`daily_lead_limit` >= 0);
--> statement-breakpoint
ALTER TABLE `whatsapp_numbers` ADD COLUMN `is_backup` integer DEFAULT 0 NOT NULL CHECK (`is_backup` IN (0, 1));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `whatsapp_numbers_admin_credential_idx` ON `whatsapp_numbers` (`admin_credential_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `product_cs_assignments` (
  `product_id` integer NOT NULL REFERENCES `products`(`id`) ON DELETE CASCADE,
  `whatsapp_number_id` integer NOT NULL REFERENCES `whatsapp_numbers`(`id`) ON DELETE CASCADE,
  `created_at` text NOT NULL,
  PRIMARY KEY (`product_id`, `whatsapp_number_id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `product_cs_assignments_wa_idx` ON `product_cs_assignments` (`whatsapp_number_id`);
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `assigned_whatsapp_id` integer REFERENCES `whatsapp_numbers`(`id`) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `assigned_cs_id` integer REFERENCES `admin_credentials`(`id`) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `assigned_cs_name` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `assigned_whatsapp_phone` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `cs_assignment_overflow` integer DEFAULT 0 NOT NULL CHECK (`cs_assignment_overflow` IN (0, 1));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `orders_assigned_wa_created_idx` ON `orders` (`assigned_whatsapp_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `orders_assigned_cs_idx` ON `orders` (`assigned_cs_id`);
