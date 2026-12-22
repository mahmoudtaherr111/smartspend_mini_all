CREATE TABLE `voice_projects` (
	`id` int AUTO_INCREMENT NOT NULL,
	`label` varchar(60) NOT NULL,
	`api_key_encrypted` text NOT NULL,
	`tier` varchar(10) NOT NULL DEFAULT 'free',
	`max_calls` int NOT NULL DEFAULT 5,
	`input_tpm` int NOT NULL DEFAULT 65000,
	`is_active` boolean NOT NULL DEFAULT true,
	`priority` int NOT NULL DEFAULT 10,
	`note` varchar(200),
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `voice_projects_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `voice_projects_active_idx` ON `voice_projects` (`is_active`,`priority`);