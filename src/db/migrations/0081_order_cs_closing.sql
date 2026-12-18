-- Orthogonal CS workflow closing state (PRD A48, REQ-282, ADR-039) plus
-- composite index for completed follow-up filters (REQ-281).
-- Written only by the explicit CS action endpoint; never by order-lifecycle
-- or dispatch paths. Operator identity stays in order_follow_ups.updated_by.
ALTER TABLE `orders` ADD COLUMN `cs_closing_status` text CHECK (`cs_closing_status` IS NULL OR `cs_closing_status` IN ('open', 'closed', 'lost'));
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `cs_closed_at` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `order_follow_ups_order_completed_idx` ON `order_follow_ups` (`order_id`, `completed`);
