-- An index per question the app asks of a long history: a page or a range of it is read, never all of it. The new indexes
-- stand before the ones they replace go.
ALTER TABLE `user_wallets` ADD `settled_from` datetime;--> statement-breakpoint
ALTER TABLE `user_wallets` ADD `settled_to` datetime;--> statement-breakpoint
ALTER TABLE `user_wallets` ADD `settled_moved` decimal(14,2);--> statement-breakpoint
CREATE INDEX `capture_ai_jobs_user_outcome_idx` ON `capture_ai_jobs` (`user_id`,`user_type`,`status`,`outcome`);--> statement-breakpoint
CREATE INDEX `capture_events_user_idx` ON `capture_events` (`user_id`,`user_type`,`id`);--> statement-breakpoint
CREATE INDEX `cashflow_settlements_user_due_idx` ON `cashflow_settlements` (`user_id`,`user_type`,`due_day`);--> statement-breakpoint
CREATE INDEX `chat_conv_user_last_idx` ON `chat_conversations` (`user_id`,`user_type`,`last_message_at`);--> statement-breakpoint
CREATE INDEX `in_app_notif_user_created_idx` ON `in_app_notifications` (`user_id`,`user_type`,`created_at`);--> statement-breakpoint
DROP INDEX `chat_conv_user_idx` ON `chat_conversations`;--> statement-breakpoint
DROP INDEX `in_app_notif_user_idx` ON `in_app_notifications`;
