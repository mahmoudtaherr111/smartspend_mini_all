ALTER TABLE `local_users` ADD `phone_verified_at` datetime;
--> statement-breakpoint
UPDATE `whatsapp_contacts` SET `bsuid` = NULL WHERE `linked_at` IS NULL;
