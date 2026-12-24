CREATE TABLE `recording_usage_monthly` (
	`user_id` int NOT NULL,
	`user_type` varchar(50) NOT NULL,
	`month` varchar(7) NOT NULL,
	`requests` int NOT NULL DEFAULT 0,
	`charged_tokens` int NOT NULL DEFAULT 0,
	`reserved_tokens` int NOT NULL DEFAULT 0,
	`current_day` varchar(10) NOT NULL,
	`daily_requests` int NOT NULL DEFAULT 0,
	`updated_at` timestamp DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `recording_usage_monthly_pk` PRIMARY KEY(`user_id`,`user_type`,`month`)
);
--> statement-breakpoint
CREATE TABLE `user_purpose_counts` (
	`user_id` int NOT NULL,
	`user_type` varchar(50) NOT NULL,
	`scope` varchar(16) NOT NULL,
	`purpose_category_id` varchar(64) NOT NULL,
	`purpose_sub_id` varchar(64) NOT NULL,
	`save_count` int NOT NULL DEFAULT 0,
	`updated_at` timestamp DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `user_purpose_counts_pk` PRIMARY KEY(`user_id`,`user_type`,`scope`,`purpose_category_id`,`purpose_sub_id`)
);
--> statement-breakpoint
DROP INDEX `cls_log_user_idx` ON `classification_logs`;--> statement-breakpoint
CREATE INDEX `cls_log_user_created_idx` ON `classification_logs` (`user_id`,`user_type`,`created_at`);--> statement-breakpoint
CREATE INDEX `recording_requests_owner_cls_log` ON `recording_requests` (`user_id`,`user_type`,`classification_log_id`);--> statement-breakpoint
ALTER TABLE `expenses` ADD CONSTRAINT `expenses_id_unique` UNIQUE(`id`);--> statement-breakpoint
ALTER TABLE `expenses`
	DROP PRIMARY KEY,
	ADD PRIMARY KEY(`user_id`,`user_type`,`date`,`id`),
	ADD `parent_expense_id` int,
	DROP INDEX `expenses_date_idx`,
	DROP INDEX `expenses_user_date_idx`,
	DROP INDEX `expenses_type_idx`,
	DROP INDEX `expenses_category_idx`,
	DROP INDEX `expenses_status_idx`,
	DROP INDEX `expenses_business_idx`,
	DROP INDEX `expenses_contact_idx`,
	DROP INDEX `expenses_classification_log_idx`,
	DROP INDEX `expenses_wallet_idx`,
	DROP INDEX `expenses_covering_rollup_idx`,
	ADD INDEX `expenses_owner_parent_idx` (`user_id`,`user_type`,`parent_expense_id`),
	ADD INDEX `expenses_owner_wallet_idx` (`user_id`,`user_type`,`wallet_id`,`date`),
	ADD INDEX `expenses_owner_contact_idx` (`user_id`,`user_type`,`contact_id`,`date`),
	ADD INDEX `expenses_owner_business_date_idx` (`user_id`,`user_type`,`business_id`,`date`),
	ADD INDEX `expenses_owner_cls_log_idx` (`user_id`,`user_type`,`classification_log_id`);--> statement-breakpoint
UPDATE `expenses` SET `business_id` = NULL WHERE `business_id` = 0;--> statement-breakpoint
UPDATE `expenses` child
JOIN `expenses` parent
	ON parent.`user_id` = child.`user_id`
	AND parent.`user_type` = child.`user_type`
	AND parent.`id` = CAST(JSON_UNQUOTE(JSON_EXTRACT(child.`parsed_metadata`, '$.capture.parentExpenseId')) AS UNSIGNED)
	AND JSON_EXTRACT(parent.`parsed_metadata`, '$.capture.eventId') = JSON_EXTRACT(child.`parsed_metadata`, '$.capture.feeOfEventId')
SET child.`parent_expense_id` = parent.`id`
WHERE child.`parent_expense_id` IS NULL
	AND child.`client_request_id` LIKE 'cap:e%:fee'
	AND JSON_TYPE(JSON_EXTRACT(child.`parsed_metadata`, '$.capture.parentExpenseId')) IN ('INTEGER', 'DOUBLE', 'DECIMAL');--> statement-breakpoint
INSERT INTO `user_purpose_counts` (`user_id`, `user_type`, `scope`, `purpose_category_id`, `purpose_sub_id`, `save_count`)
SELECT `user_id`, `user_type`,
	CASE WHEN `business_id` IS NULL THEN 'personal' ELSE 'business' END,
	`purpose_category_id`, `purpose_sub_id`, COUNT(*)
FROM `expenses`
WHERE `purpose_version` = '2.0' AND `purpose_category_id` IS NOT NULL AND `purpose_sub_id` IS NOT NULL
GROUP BY `user_id`, `user_type`, CASE WHEN `business_id` IS NULL THEN 'personal' ELSE 'business' END, `purpose_category_id`, `purpose_sub_id`
ON DUPLICATE KEY UPDATE `save_count` = VALUES(`save_count`);--> statement-breakpoint
INSERT INTO `recording_usage_monthly` (`user_id`, `user_type`, `month`, `requests`, `charged_tokens`, `reserved_tokens`, `current_day`, `daily_requests`)
SELECT r.`user_id`, r.`user_type`, r.`month`,
	COUNT(*),
	COALESCE(SUM(r.`charged_tokens`), 0),
	COALESCE(SUM(r.`reserved_tokens`), 0),
	m.`max_day`,
	SUM(CASE WHEN r.`day` = m.`max_day` THEN 1 ELSE 0 END)
FROM `recording_requests` r
JOIN (
	SELECT `user_id`, `user_type`, `month`, MAX(`day`) AS `max_day`
	FROM `recording_requests`
	GROUP BY `user_id`, `user_type`, `month`
) m ON m.`user_id` = r.`user_id` AND m.`user_type` = r.`user_type` AND m.`month` = r.`month`
GROUP BY r.`user_id`, r.`user_type`, r.`month`, m.`max_day`
ON DUPLICATE KEY UPDATE
	`requests` = VALUES(`requests`),
	`charged_tokens` = VALUES(`charged_tokens`),
	`reserved_tokens` = VALUES(`reserved_tokens`),
	`current_day` = VALUES(`current_day`),
	`daily_requests` = VALUES(`daily_requests`);
