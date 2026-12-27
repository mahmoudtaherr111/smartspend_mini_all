ALTER TABLE `ai_cost_monthly` DROP INDEX `ai_cost_monthly_idx`;--> statement-breakpoint
ALTER TABLE `ai_cost_monthly` ADD `channel` varchar(30) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_token_ledgers` ADD `outcome` varchar(32) DEFAULT 'ok' NOT NULL;--> statement-breakpoint
ALTER TABLE `capture_events` ADD `corrected_at` datetime;--> statement-breakpoint
ALTER TABLE `ai_cost_monthly` ADD CONSTRAINT `ai_cost_monthly_idx` UNIQUE(`user_id`,`user_type`,`billing_period`,`channel`,`provider_slug`,`model_id`);--> statement-breakpoint
CREATE INDEX `ai_cost_monthly_period_idx` ON `ai_cost_monthly` (`billing_period`);--> statement-breakpoint
CREATE INDEX `capture_events_user_linked_idx` ON `capture_events` (`user_id`,`user_type`,`linked_event_id`);--> statement-breakpoint
CREATE INDEX `clarifications_status_created_idx` ON `pending_clarifications` (`status`,`created_at`,`id`);