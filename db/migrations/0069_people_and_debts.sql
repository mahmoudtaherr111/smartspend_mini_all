ALTER TABLE `cashflow_settlements` ADD `closes_due` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `cashflow_settlements` ADD `client_request_id` varchar(64);--> statement-breakpoint
ALTER TABLE `scheduled_cashflows` ADD `opening_recorded` decimal(12,2) DEFAULT '0.00' NOT NULL;--> statement-breakpoint
ALTER TABLE `user_contacts` ADD `archived_at` datetime;--> statement-breakpoint
ALTER TABLE `cashflow_settlements` ADD CONSTRAINT `cashflow_settlements_request_unique` UNIQUE(`user_id`,`user_type`,`client_request_id`);