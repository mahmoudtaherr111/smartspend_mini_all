CREATE TABLE `notification_sends` (
	`id` int AUTO_INCREMENT NOT NULL,
	`request_key` varchar(100) NOT NULL,
	`template_id` int,
	`type` varchar(50) NOT NULL,
	`title_ar` varchar(255) NOT NULL,
	`body_ar` text NOT NULL,
	`title_en` varchar(255),
	`body_en` text,
	`action_url` varchar(500) NOT NULL,
	`audience` json NOT NULL,
	`status` varchar(10) NOT NULL DEFAULT 'queued',
	`cursor_type` varchar(10) NOT NULL DEFAULT 'oauth',
	`cursor_id` int NOT NULL DEFAULT 0,
	`lease_until` datetime,
	`people` int NOT NULL DEFAULT 0,
	`devices` int NOT NULL DEFAULT 0,
	`sent` int NOT NULL DEFAULT 0,
	`failed` int NOT NULL DEFAULT 0,
	`removed` int NOT NULL DEFAULT 0,
	`created_by` int,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`finished_at` datetime,
	CONSTRAINT `notification_sends_id` PRIMARY KEY(`id`),
	CONSTRAINT `notification_sends_request_unique` UNIQUE(`request_key`)
);
--> statement-breakpoint
ALTER TABLE `commitment_reminders` ADD `notification_id` int;--> statement-breakpoint
ALTER TABLE `commitment_reminders` ADD `delivery` varchar(10);--> statement-breakpoint
ALTER TABLE `notification_logs` ADD `send_id` int;--> statement-breakpoint
ALTER TABLE `scheduled_cashflows` ADD `next_reminder_at` datetime;--> statement-breakpoint
ALTER TABLE `notification_logs` ADD CONSTRAINT `notif_logs_send_person_unique` UNIQUE(`send_id`,`user_type`,`user_id`);--> statement-breakpoint
CREATE INDEX `notification_sends_status_idx` ON `notification_sends` (`status`,`id`);--> statement-breakpoint
CREATE INDEX `commitment_reminders_delivery_idx` ON `commitment_reminders` (`delivery`,`channel`);--> statement-breakpoint
CREATE INDEX `scheduled_cashflows_reminder_idx` ON `scheduled_cashflows` (`status`,`reminders_enabled`,`next_reminder_at`);--> statement-breakpoint
CREATE INDEX `whatsapp_messages_billed_idx` ON `whatsapp_messages` (`billable`,`sent_at`);