CREATE TABLE `voice_line_stats` (
	`slot` datetime NOT NULL,
	`project` varchar(20) NOT NULL,
	`kind` varchar(40) NOT NULL,
	`value` int NOT NULL DEFAULT 0,
	CONSTRAINT `voice_line_stats_slot_project_kind_pk` PRIMARY KEY(`slot`,`project`,`kind`)
);
--> statement-breakpoint
CREATE TABLE `voice_line_waiters` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`user_type` varchar(50) NOT NULL,
	`plan` varchar(20) NOT NULL DEFAULT 'free',
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `voice_line_waiters_id` PRIMARY KEY(`id`),
	CONSTRAINT `voice_line_waiters_user_uq` UNIQUE(`user_id`,`user_type`)
);
--> statement-breakpoint
ALTER TABLE `voice_calls` ADD `project` varchar(20);--> statement-breakpoint
ALTER TABLE `voice_projects` ADD `audience` varchar(12) DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE `voice_projects` ADD `key_error` varchar(40);--> statement-breakpoint
ALTER TABLE `voice_projects` ADD `key_error_at` datetime;--> statement-breakpoint
CREATE INDEX `voice_line_waiters_created_idx` ON `voice_line_waiters` (`created_at`);