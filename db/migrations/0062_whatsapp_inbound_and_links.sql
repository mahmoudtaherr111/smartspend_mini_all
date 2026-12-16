CREATE TABLE `whatsapp_inbound` (
	`id` int AUTO_INCREMENT NOT NULL,
	`meta_message_id` varchar(128) NOT NULL,
	`user_id` int,
	`user_type` varchar(50),
	`bsuid` varchar(160),
	`sender` varchar(20),
	`kind` varchar(16) NOT NULL,
	`body` text,
	`media_id` varchar(128),
	`media_mime` varchar(64),
	`context_id` varchar(128),
	`payload` varchar(200),
	`status` varchar(16) NOT NULL DEFAULT 'pending',
	`attempts` int NOT NULL DEFAULT 0,
	`received_at` datetime NOT NULL,
	`processed_at` datetime,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `whatsapp_inbound_id` PRIMARY KEY(`id`),
	CONSTRAINT `whatsapp_inbound_meta_idx` UNIQUE(`meta_message_id`)
);
--> statement-breakpoint
ALTER TABLE `whatsapp_contacts` ADD `wa_number` varchar(20);--> statement-breakpoint
ALTER TABLE `whatsapp_contacts` ADD `linked_at` datetime;--> statement-breakpoint
ALTER TABLE `whatsapp_contacts` ADD `conversation_id` int;--> statement-breakpoint
ALTER TABLE `whatsapp_messages` ADD `billable` boolean;--> statement-breakpoint
CREATE INDEX `whatsapp_inbound_user_idx` ON `whatsapp_inbound` (`user_id`,`user_type`,`status`,`received_at`);--> statement-breakpoint
CREATE INDEX `whatsapp_inbound_due_idx` ON `whatsapp_inbound` (`status`,`received_at`);--> statement-breakpoint
CREATE INDEX `whatsapp_contacts_wa_number_idx` ON `whatsapp_contacts` (`wa_number`);