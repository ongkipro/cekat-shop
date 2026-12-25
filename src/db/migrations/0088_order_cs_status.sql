-- The customer-service work status of an order (OrderOnline "Mark As":
-- Pending, Processing, Complete, Cancel), kept apart from shipping_status,
-- which belongs to the courier and the shipment. Marking an order changes
-- nothing at Mengantar, in payment, or in the order's lifecycle. NULL means
-- never marked; a store that never shows the control never writes it.
-- Additive and nullable: every install applies it with no behaviour change.
ALTER TABLE `orders` ADD COLUMN `cs_status` text
  CHECK (`cs_status` IS NULL OR `cs_status` IN ('pending', 'processing', 'complete', 'cancelled'));
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `cs_status_at` text;
