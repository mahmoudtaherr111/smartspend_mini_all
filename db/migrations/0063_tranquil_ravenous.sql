ALTER TABLE `capture_markers` ADD `hits` int DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `capture_markers` ADD `last_hit_at` datetime;