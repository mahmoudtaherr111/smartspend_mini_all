ALTER TABLE `capture_ai_days` ADD `free_cost_usd` decimal(16,8) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE `local_users` ADD `phone_verified_at` datetime;--> statement-breakpoint
ALTER TABLE `push_subscriptions` ADD `installation_id` varchar(64);--> statement-breakpoint
ALTER TABLE `sessions` ADD `installation_id` varchar(64);--> statement-breakpoint
CREATE INDEX `push_subs_installation_idx` ON `push_subscriptions` (`user_id`,`user_type`,`installation_id`);--> statement-breakpoint
CREATE INDEX `sessions_installation_idx` ON `sessions` (`user_id`,`user_type`,`installation_id`);--> statement-breakpoint
UPDATE `whatsapp_contacts` SET `bsuid` = NULL WHERE `linked_at` IS NULL;
