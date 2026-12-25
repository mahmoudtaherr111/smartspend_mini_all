CREATE TABLE `goal_contributions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`user_type` varchar(50) NOT NULL,
	`goal_id` int NOT NULL,
	`amount` decimal(12,2) NOT NULL,
	`client_request_id` varchar(64) NOT NULL,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `goal_contributions_id` PRIMARY KEY(`id`),
	CONSTRAINT `goal_contributions_request_unique` UNIQUE(`user_id`,`user_type`,`client_request_id`)
);
--> statement-breakpoint
ALTER TABLE `local_users` ADD `google_union_id` varchar(255);--> statement-breakpoint
ALTER TABLE `local_users` ADD CONSTRAINT `local_users_google_union_id_unique` UNIQUE(`google_union_id`);--> statement-breakpoint
CREATE INDEX `goal_contributions_goal_idx` ON `goal_contributions` (`user_id`,`user_type`,`goal_id`,`id`);