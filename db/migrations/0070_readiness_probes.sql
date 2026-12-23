CREATE TABLE `readiness_probes` (
	`id` tinyint NOT NULL,
	`checked_at` datetime NOT NULL,
	CONSTRAINT `readiness_probes_id` PRIMARY KEY(`id`)
);
