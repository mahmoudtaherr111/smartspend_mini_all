CREATE TABLE `capture_drop_days` (
	`day` varchar(10) NOT NULL,
	`source_slug` varchar(64) NOT NULL,
	`reason` varchar(16) NOT NULL,
	`drops` int NOT NULL DEFAULT 0,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `capture_drop_days_day_source_slug_reason_pk` PRIMARY KEY(`day`,`source_slug`,`reason`)
);
--> statement-breakpoint
ALTER TABLE `capture_ai_reservations` ADD `signal_id` int;--> statement-breakpoint
ALTER TABLE `capture_ai_reservations` ADD `imported` boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `capture_drop_days_created` ON `capture_drop_days` (`created_at`);