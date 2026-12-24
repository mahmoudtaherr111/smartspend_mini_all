CREATE TABLE `store_accounts` (
	`token` varchar(36) NOT NULL,
	`user_id` int NOT NULL,
	`user_type` varchar(50) NOT NULL,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `store_accounts_token` PRIMARY KEY(`token`)
);
--> statement-breakpoint
CREATE INDEX `store_accounts_user_idx` ON `store_accounts` (`user_id`,`user_type`);