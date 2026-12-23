ALTER TABLE `push_subscriptions` ADD `installation_id` varchar(64);--> statement-breakpoint
ALTER TABLE `sessions` ADD `installation_id` varchar(64);--> statement-breakpoint
CREATE INDEX `push_subs_installation_idx` ON `push_subscriptions` (`user_id`,`user_type`,`installation_id`);--> statement-breakpoint
CREATE INDEX `sessions_installation_idx` ON `sessions` (`user_id`,`user_type`,`installation_id`);