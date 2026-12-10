CREATE TABLE `voice_user_overrides` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`user_type` varchar(50) NOT NULL,
	`enabled` boolean,
	`extra_minutes_month` int NOT NULL DEFAULT 0,
	`max_call_seconds` int,
	`calls_per_day` int,
	`daily_cost_cap_usd` decimal(10,4),
	`monthly_cost_cap_usd` decimal(10,4),
	`monthly_token_cap` int,
	`note` varchar(200),
	`updated_by_admin_id` int,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `voice_user_overrides_id` PRIMARY KEY(`id`),
	CONSTRAINT `voice_user_overrides_user_uq` UNIQUE(`user_id`,`user_type`)
);
--> statement-breakpoint
ALTER TABLE `ai_memory_items` ADD `section` varchar(20) DEFAULT 'note' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_memory_items` ADD `valid_until` datetime;--> statement-breakpoint
ALTER TABLE `ai_memory_items` ADD `last_used_at` datetime;--> statement-breakpoint
CREATE INDEX `ai_memory_section_idx` ON `ai_memory_items` (`user_id`,`user_type`,`status`,`section`);--> statement-breakpoint
CREATE INDEX `ai_memory_valid_until_idx` ON `ai_memory_items` (`status`,`valid_until`);--> statement-breakpoint
UPDATE `ai_memory_items` SET `section` = CASE
  WHEN JSON_UNQUOTE(JSON_EXTRACT(`metadata`, '$.slot')) IN ('income.payday', 'income.monthly', 'income.side', 'work.type', 'housing.rent', 'family.support', 'money.priority')
    OR JSON_UNQUOTE(JSON_EXTRACT(`metadata`, '$.slot')) LIKE 'life:%' THEN 'profile'
  WHEN JSON_UNQUOTE(JSON_EXTRACT(`metadata`, '$.slot')) LIKE 'preference.%'
    OR JSON_UNQUOTE(JSON_EXTRACT(`metadata`, '$.slot')) LIKE 'refusal:%' THEN 'boundary'
  WHEN JSON_UNQUOTE(JSON_EXTRACT(`metadata`, '$.slot')) LIKE 'goal:%'
    OR JSON_UNQUOTE(JSON_EXTRACT(`metadata`, '$.slot')) LIKE 'followup:%' THEN 'thread'
  WHEN `memory_type` = 'summary' THEN 'episode'
  WHEN `memory_type` = 'followup' THEN 'thread'
  WHEN `memory_type` = 'refusal' THEN 'boundary'
  WHEN JSON_EXTRACT(`metadata`, '$.explicit') = TRUE THEN 'note'
  WHEN `memory_type` IN ('plan', 'agreement') THEN 'thread'
  WHEN `memory_type` = 'preference' THEN 'boundary'
  ELSE 'note'
END;--> statement-breakpoint
UPDATE `ai_memory_items`
SET `valid_until` = STR_TO_DATE(LEFT(JSON_UNQUOTE(JSON_EXTRACT(`metadata`, '$.validUntil')), 19), '%Y-%m-%dT%H:%i:%s')
WHERE JSON_UNQUOTE(JSON_EXTRACT(`metadata`, '$.validUntil')) REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}';
