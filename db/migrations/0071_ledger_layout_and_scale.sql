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
WITH `named_purposes` (`category`, `sub_category`, `purpose_category_id`, `purpose_sub_id`) AS (
	VALUES
		ROW('أكل وشرب', 'لحوم ودواجن', 'groceries', 'meat_poultry_fish'),
		ROW('أكل وشرب', 'مخبوزات', 'groceries', 'bakery'),
		ROW('أكل وشرب', 'مطعم', 'dining', 'restaurant'),
		ROW('أكل وشرب', 'وجبات سريعة', 'dining', 'fast_food'),
		ROW('أكل وشرب', 'قهوة وكافيه', 'dining', 'cafe'),
		ROW('أكل وشرب', 'دليفري', 'dining', 'delivery'),
		ROW('أكل وشرب', 'سناكس', 'dining', 'sweets_snacks'),
		ROW('أكل وشرب', 'عام', 'dining', 'other'),
		ROW('مواصلات', 'أوبر/كريم', 'transport', 'ride_apps'),
		ROW('مواصلات', 'مترو', 'transport', 'metro'),
		ROW('مواصلات', 'ميكروباص', 'transport', 'microbus_bus'),
		ROW('مواصلات', 'قطر', 'transport', 'train_intercity'),
		ROW('مواصلات', 'عام', 'transport', 'other'),
		ROW('مواصلات', 'بنزين', 'car', 'fuel'),
		ROW('مواصلات', 'ركنة', 'car', 'wash_parking_tolls'),
		ROW('خدمات حكومية', 'رخصة', 'car', 'license_fines'),
		ROW('فواتير', 'كهرباء', 'bills', 'electricity'),
		ROW('فواتير', 'مياه', 'bills', 'water'),
		ROW('فواتير', 'غاز', 'bills', 'gas'),
		ROW('فواتير', 'إنترنت', 'bills', 'internet_landline'),
		ROW('فواتير', 'شحن رصيد', 'bills', 'mobile'),
		ROW('فواتير', 'عام', 'bills', 'other'),
		ROW('سكن', 'إيجار', 'housing', 'rent'),
		ROW('سكن', 'أثاث', 'housing', 'furniture'),
		ROW('سكن', 'أجهزة منزلية', 'housing', 'appliances'),
		ROW('سكن', 'منظفات', 'housing', 'supplies'),
		ROW('سكن', 'خدمات البيت', 'housing', 'home_services'),
		ROW('سكن', 'عام', 'housing', 'other'),
		ROW('تسوق', 'ملابس', 'shopping', 'clothes'),
		ROW('تسوق', 'أحذية', 'shopping', 'shoes_bags'),
		ROW('تسوق', 'أجهزة إلكترونية', 'shopping', 'electronics'),
		ROW('تسوق', 'إكسسوارات', 'shopping', 'accessories'),
		ROW('تسوق', 'عام', 'shopping', 'other'),
		ROW('عناية شخصية', 'حلاق وكوافير', 'personal_care', 'barber_salon'),
		ROW('عناية شخصية', 'مستحضرات وعناية', 'personal_care', 'cosmetics'),
		ROW('عناية شخصية', 'عام', 'personal_care', 'other'),
		ROW('صحة', 'دكتور', 'health', 'doctor'),
		ROW('صحة', 'صيدلية', 'health', 'pharmacy'),
		ROW('صحة', 'تحاليل', 'health', 'lab_scan'),
		ROW('صحة', 'مستشفى', 'health', 'hospital'),
		ROW('صحة', 'أسنان', 'health', 'dental'),
		ROW('صحة', 'نظارات', 'health', 'optical'),
		ROW('أطفال', 'حضانة', 'kids', 'nursery'),
		ROW('أطفال', 'بامبرز ولبن أطفال', 'kids', 'baby_supplies'),
		ROW('أطفال', 'هدوم ولعب', 'kids', 'clothes_toys'),
		ROW('أطفال', 'مصروف العيال', 'kids', 'pocket_money'),
		ROW('تعليم', 'جامعة', 'education', 'university'),
		ROW('تعليم', 'دروس خصوصية', 'education', 'tutoring'),
		ROW('تعليم', 'كورسات', 'education', 'courses'),
		ROW('تعليم', 'كتب', 'education', 'books_supplies'),
		ROW('تعليم', 'عام', 'education', 'other'),
		ROW('ترفيه', 'خروجة', 'entertainment', 'outing'),
		ROW('ترفيه', 'سينما', 'entertainment', 'cinema_events'),
		ROW('ترفيه', 'ألعاب', 'entertainment', 'gaming'),
		ROW('ترفيه', 'رياضة وجيم', 'entertainment', 'sports_gym'),
		ROW('مواصلات', 'طيران', 'travel', 'flights'),
		ROW('اشتراكات', 'منصات مشاهدة', 'subscriptions', 'streaming'),
		ROW('اشتراكات', 'موسيقى', 'subscriptions', 'music'),
		ROW('اشتراكات', 'برمجيات', 'subscriptions', 'apps_software'),
		ROW('اشتراكات', 'أدوات AI', 'subscriptions', 'ai_tools'),
		ROW('اشتراكات', 'عام', 'subscriptions', 'other'),
		ROW('تدخين', 'سجائر', 'smoking', 'cigarettes'),
		ROW('تدخين', 'فيب/ليكود', 'smoking', 'vape'),
		ROW('تدخين', 'شيشة/معسل', 'smoking', 'shisha'),
		ROW('تدخين', 'عام', 'smoking', 'other'),
		ROW('هدايا وصدقات', 'نقطة وواجب', 'gifts_occasions', 'social_duty'),
		ROW('هدايا وصدقات', 'عيدية', 'gifts_occasions', 'eidiya'),
		ROW('هدايا وصدقات', 'فرح/خطوبة', 'gifts_occasions', 'marriage'),
		ROW('هدايا وصدقات', 'عيد ميلاد', 'gifts_occasions', 'family_events'),
		ROW('هدايا وصدقات', 'زكاة', 'charity', 'zakat'),
		ROW('هدايا وصدقات', 'أضحية', 'charity', 'udhiya'),
		ROW('أقساط وفوايد', 'فوايد قروض', 'financial_fees', 'interest'),
		ROW('أقساط وفوايد', 'رسوم بنكية', 'financial_fees', 'bank_fees'),
		ROW('خدمات حكومية', 'توثيق', 'government', 'documents'),
		ROW('خدمات حكومية', 'ضرائب', 'government', 'taxes'),
		ROW('عمل', 'مستلزمات مكتب', 'work', 'supplies_tools'),
		ROW('عمل', 'إعلانات وتسويق', 'work', 'marketing'),
		ROW('عمل', 'شحن بضاعة', 'work', 'shipping'),
		ROW('عمل', 'استضافة', 'work', 'software_hosting'),
		ROW('حيوانات أليفة', 'أكل', 'pets', 'food'),
		ROW('حيوانات أليفة', 'طبيب بيطري', 'pets', 'vet'),
		ROW('متنوعات', 'بقشيش', 'misc', 'tips'),
		ROW('متنوعات', 'عام', 'misc', 'other'),
		ROW('تحويل', 'جمعية', 'gam3eya', 'other'),
		ROW('تحويل', 'سحب ATM', 'own_money', 'cash'),
		ROW('تحويل', 'ادخار', 'own_money', 'savings'),
		ROW('تحويل', 'أشخاص', 'people_transfer', 'other'),
		ROW('استثمار', 'ذهب', 'investment', 'gold'),
		ROW('استثمار', 'أسهم', 'investment', 'stocks_funds'),
		ROW('استثمار', 'عقارات', 'investment', 'real_estate'),
		ROW('استثمار', 'عملات رقمية', 'investment', 'crypto'),
		ROW('مرتب', 'مكافأة/بونص', 'salary', 'bonus'),
		ROW('مرتب', 'أوفر تايم', 'salary', 'overtime'),
		ROW('مرتب', 'بدلات', 'salary', 'allowance'),
		ROW('عمل حر', 'عمولة', 'business_income', 'commission'),
		ROW('عمل حر', 'سبوبة', 'business_income', 'side_gig'),
		ROW('عوائد استثمار', 'فوائد', 'returns', 'interest'),
		ROW('هدايا وعيديات', 'عيدية', 'gifts_received', 'eidiya'),
		ROW('هدايا وعيديات', 'نقطة', 'gifts_received', 'nokta'),
		ROW('هدايا وعيديات', 'عام', 'gifts_received', 'other'),
		ROW('دخل آخر', 'بيع حاجة', 'other_income', 'sold_item'),
		ROW('عوائد استثمار', 'كاش باك', 'other_income', 'cashback_prizes'),
		ROW('دخل آخر', 'مرتجعات واسترداد', 'other_income', 'refund')
),
`saved_purposes` AS (
	SELECT e.`user_id`, e.`user_type`, IF(e.`business_id` IS NULL, 'personal', 'business') AS `scope`,
		IF(e.`purpose_version` = '2.1' AND e.`purpose_category_id` IS NOT NULL AND e.`purpose_sub_id` IS NOT NULL, e.`purpose_category_id`, n.`purpose_category_id`) AS `purpose_category_id`,
		IF(e.`purpose_version` = '2.1' AND e.`purpose_category_id` IS NOT NULL AND e.`purpose_sub_id` IS NOT NULL, e.`purpose_sub_id`, n.`purpose_sub_id`) AS `purpose_sub_id`
	FROM `expenses` e
	LEFT JOIN `named_purposes` n ON n.`category` = e.`category` AND n.`sub_category` = COALESCE(NULLIF(e.`sub_category`, ''), 'عام')
)
SELECT `user_id`, `user_type`, `scope`, `purpose_category_id`, `purpose_sub_id`, COUNT(*)
FROM `saved_purposes`
WHERE `purpose_category_id` IS NOT NULL
GROUP BY `user_id`, `user_type`, `scope`, `purpose_category_id`, `purpose_sub_id`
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
