CREATE TABLE `staff_second_steps` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`user_type` varchar(50) NOT NULL,
	`secret` varchar(255),
	`pending_secret` varchar(255),
	`last_step` int NOT NULL DEFAULT 0,
	`recovery_codes` json,
	`confirmed_at` datetime,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `staff_second_steps_id` PRIMARY KEY(`id`),
	CONSTRAINT `staff_second_steps_user_idx` UNIQUE(`user_id`,`user_type`)
);
--> statement-breakpoint
ALTER TABLE `sessions` ADD `staff_until` datetime;--> statement-breakpoint
ALTER TABLE `store_purchases` ADD `is_test` boolean DEFAULT false NOT NULL;