ALTER TABLE `push_subscriptions` ADD `token_hash` varchar(64);--> statement-breakpoint
ALTER TABLE `push_subscriptions` ADD `app_version` varchar(32);--> statement-breakpoint
ALTER TABLE `push_subscriptions` ADD `last_seen_at` datetime;--> statement-breakpoint
ALTER TABLE `push_subscriptions` ADD `last_sent_at` datetime;--> statement-breakpoint
ALTER TABLE `push_subscriptions` ADD `last_error` varchar(64);--> statement-breakpoint
-- One row per device: the hash of the FCM token, or of the Web Push endpoint, as api/profile-router.ts computes it.
UPDATE `push_subscriptions` SET `token_hash` = SHA2(COALESCE(NULLIF(`fcm_token`, ''), `endpoint`), 256), `last_seen_at` = `created_at` WHERE `token_hash` IS NULL;--> statement-breakpoint
-- The same device saved twice (two registrations racing) keeps its newest row.
DELETE `older` FROM `push_subscriptions` `older` JOIN `push_subscriptions` `newer` ON `newer`.`token_hash` = `older`.`token_hash` AND `newer`.`id` > `older`.`id`;--> statement-breakpoint
ALTER TABLE `push_subscriptions` ADD CONSTRAINT `push_subs_token_hash_unique` UNIQUE(`token_hash`);
