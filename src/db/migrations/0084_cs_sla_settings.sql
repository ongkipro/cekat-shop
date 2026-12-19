-- Configurable CS SLA target settings (First Response & Closing) with optional
-- WIB working hours, plus immutable first-follow-up timestamp on orders so
-- subsequent note edits never skew First Response Time (FRT) SLA metrics.
ALTER TABLE `stores` ADD COLUMN `cs_sla_response_minutes` integer NOT NULL DEFAULT 5 CHECK (`cs_sla_response_minutes` >= 1 AND `cs_sla_response_minutes` <= 1440);
--> statement-breakpoint
ALTER TABLE `stores` ADD COLUMN `cs_sla_closing_minutes` integer NOT NULL DEFAULT 120 CHECK (`cs_sla_closing_minutes` >= 1 AND `cs_sla_closing_minutes` <= 10080);
--> statement-breakpoint
ALTER TABLE `stores` ADD COLUMN `cs_sla_work_hours_enabled` integer NOT NULL DEFAULT 0 CHECK (`cs_sla_work_hours_enabled` IN (0, 1));
--> statement-breakpoint
ALTER TABLE `stores` ADD COLUMN `cs_sla_work_start` text NOT NULL DEFAULT '08:00';
--> statement-breakpoint
ALTER TABLE `stores` ADD COLUMN `cs_sla_work_end` text NOT NULL DEFAULT '21:00';
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `first_followed_up_at` text;
--> statement-breakpoint
UPDATE `orders`
   SET `first_followed_up_at` = (
     SELECT MIN(ofu.updated_at)
       FROM `order_follow_ups` ofu
      WHERE ofu.order_id = `orders`.id
        AND ofu.completed = 1
   )
 WHERE `first_followed_up_at` IS NULL
   AND EXISTS (
     SELECT 1
       FROM `order_follow_ups` ofu
      WHERE ofu.order_id = `orders`.id
        AND ofu.completed = 1
   );
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `order_follow_ups_set_first_insert`
AFTER INSERT ON `order_follow_ups`
WHEN NEW.`completed` = 1
BEGIN
  UPDATE `orders`
     SET `first_followed_up_at` = COALESCE(`first_followed_up_at`, NEW.`updated_at`)
   WHERE `id` = NEW.`order_id`;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `order_follow_ups_set_first_update`
AFTER UPDATE ON `order_follow_ups`
WHEN NEW.`completed` = 1
BEGIN
  UPDATE `orders`
     SET `first_followed_up_at` = COALESCE(`first_followed_up_at`, NEW.`updated_at`)
   WHERE `id` = NEW.`order_id`;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `order_follow_ups_clear_first_update`
AFTER UPDATE ON `order_follow_ups`
WHEN NEW.`completed` = 0
BEGIN
  UPDATE `orders`
     SET `first_followed_up_at` = (
       SELECT MIN(ofu.updated_at)
         FROM `order_follow_ups` ofu
        WHERE ofu.order_id = NEW.`order_id`
          AND ofu.completed = 1
     )
   WHERE `id` = NEW.`order_id`;
END;
