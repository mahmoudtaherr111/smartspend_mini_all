CREATE INDEX `chat_msg_role_created_idx` ON `chat_messages` (`role`,`created_at`);--> statement-breakpoint
CREATE INDEX `expense_daily_rollups_day_user_idx` ON `expense_daily_rollups` (`day`,`user_type`,`user_id`,`txn_count`);--> statement-breakpoint
CREATE INDEX `expense_daily_rollups_user_day_txn_idx` ON `expense_daily_rollups` (`user_id`,`user_type`,`day`,`txn_count`);--> statement-breakpoint
CREATE INDEX `local_users_created_at_idx` ON `local_users` (`created_at`);--> statement-breakpoint
CREATE INDEX `notif_logs_sent_at_idx` ON `notification_logs` (`sent_at`);--> statement-breakpoint
CREATE INDEX `analytics_event_created_idx` ON `user_analytics` (`event`,`created_at`);--> statement-breakpoint
CREATE INDEX `users_created_at_idx` ON `users` (`created_at`);--> statement-breakpoint
CREATE INDEX `whatsapp_inbound_received_at_idx` ON `whatsapp_inbound` (`received_at`);