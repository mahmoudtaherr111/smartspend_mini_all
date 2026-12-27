CREATE INDEX `chat_msg_role_created_idx` ON `chat_messages` (`role`,`created_at`);--> statement-breakpoint
CREATE INDEX `expense_daily_rollups_day_user_idx` ON `expense_daily_rollups` (`day`,`user_type`,`user_id`,`txn_count`);--> statement-breakpoint
CREATE INDEX `notif_logs_sent_at_idx` ON `notification_logs` (`sent_at`);--> statement-breakpoint
CREATE INDEX `analytics_event_created_idx` ON `user_analytics` (`event`,`created_at`);