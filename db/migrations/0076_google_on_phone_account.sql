ALTER TABLE `local_users` ADD `google_union_id` varchar(255);--> statement-breakpoint
ALTER TABLE `local_users` ADD CONSTRAINT `local_users_google_union_id_unique` UNIQUE(`google_union_id`);