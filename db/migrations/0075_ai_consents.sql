CREATE TABLE `ai_consents` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`user_type` varchar(50) NOT NULL,
	`text_version` varchar(20) NOT NULL,
	`companies` json NOT NULL,
	`granted_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`revoked_at` datetime,
	CONSTRAINT `ai_consents_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `ai_consents_user_idx` ON `ai_consents` (`user_id`,`user_type`);