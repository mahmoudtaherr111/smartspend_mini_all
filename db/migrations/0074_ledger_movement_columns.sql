-- What an entry is (its kind, its direction, the other account of a move) moves from `parsed_metadata` to columns, and
-- the metadata loses what the columns now say (docs/decisions/0095).
--
-- needs: app stopped
-- The server before this one reads and writes the old metadata: what it saved beside this would have no kind and no
-- direction, and nothing fills them later.
--
-- For a table of any size: the columns are added without touching a row, the rows are filled a few thousand at a time,
-- each step its own transaction, and the indexes are built while the table stays writable. The indexes that serve a page
-- name `id` after `date`, the order a page is read in. Every step can be run again:
-- one that was done is skipped, and the filling goes on from the rows that have no direction yet.
CREATE TABLE IF NOT EXISTS `ledger_day_checks` (
	`user_id` int NOT NULL,
	`user_type` varchar(50) NOT NULL,
	`day` date NOT NULL,
	CONSTRAINT `ledger_day_checks_pk` PRIMARY KEY(`user_id`,`user_type`,`day`)
);
--> statement-breakpoint
SET @step = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'expenses' AND column_name = 'movement_kind') > 0, 'DO 0',
	"ALTER TABLE `expenses`
		ADD `movement_kind` enum('spending','income','personal_transfer','loan','gam3eya','own_transfer','cash_transfer','card_payment','investment','refund'),
		ADD `movement` enum('in','out'),
		ADD `counter_wallet_id` int,
		ALGORITHM=INSTANT");--> statement-breakpoint
PREPARE step FROM @step;--> statement-breakpoint
EXECUTE step;--> statement-breakpoint
DEALLOCATE PREPARE step;--> statement-breakpoint
DROP PROCEDURE IF EXISTS `fill_ledger_movement`;--> statement-breakpoint
CREATE PROCEDURE `fill_ledger_movement`()
BEGIN
	DECLARE done_id INT DEFAULT 0;
	WHILE done_id < (SELECT COALESCE(MAX(`id`), 0) FROM `expenses`) DO
		UPDATE `expenses` e
		JOIN (
			SELECT `id`,
				IF(`canonical`, `kind`, NULL) AS `movement_kind`,
				CASE
					WHEN `type` = 'income' THEN 'in'
					WHEN `type` = 'expense' THEN IF(`amount` < 0, 'in', 'out')
					WHEN `direction` IN ('incoming', 'in') THEN 'in'
					WHEN `direction` IN ('outgoing', 'out') THEN 'out'
					WHEN `canonical` THEN `said`
				END AS `movement`,
				IF(`canonical` AND `kind` IN ('own_transfer', 'cash_transfer', 'card_payment', 'investment')
					AND JSON_TYPE(`counter`) IN ('INTEGER', 'UNSIGNED INTEGER') AND `counter` BETWEEN 1 AND 2147483647, CAST(`counter` AS SIGNED), NULL) AS `counter_wallet_id`,
				IF(JSON_LENGTH(`details`) = 0, NULL, `details`) AS `parsed_metadata`
			FROM (
				SELECT r.*,
					COALESCE(JSON_TYPE(`version`) IN ('INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL') AND `version` = 1 AND `said` IN ('in', 'out')
						AND `kind` IN ('spending', 'income', 'personal_transfer', 'loan', 'gam3eya', 'own_transfer', 'cash_transfer', 'card_payment', 'investment', 'refund'), FALSE) AS `canonical`,
					CASE
						WHEN `metadata` IS NULL OR JSON_TYPE(`metadata`) <> 'OBJECT' THEN `metadata`
						WHEN `reading` IS NULL THEN JSON_REMOVE(`metadata`, '$.direction', '$.financial')
						WHEN COALESCE(JSON_EXTRACT(`reading`, '$.superseded') = TRUE, FALSE) THEN JSON_REMOVE(`metadata`, '$.direction', '$.financial', '$.reading')
						WHEN BINARY JSON_UNQUOTE(JSON_EXTRACT(`reading`, '$.v')) = BINARY `purpose_version`
							AND BINARY JSON_UNQUOTE(JSON_EXTRACT(`reading`, '$.category')) = BINARY `purpose_category_id`
							AND BINARY JSON_UNQUOTE(JSON_EXTRACT(`reading`, '$.sub')) = BINARY `purpose_sub_id`
							THEN JSON_SET(JSON_REMOVE(`metadata`, '$.direction', '$.financial', '$.reading'), '$.asRead', TRUE)
						ELSE JSON_REMOVE(`metadata`, '$.direction', '$.financial')
					END AS `details`
				FROM (
					SELECT `id`, `type`, `amount`, `purpose_version`, `purpose_category_id`, `purpose_sub_id`, `parsed_metadata` AS `metadata`,
						JSON_EXTRACT(`parsed_metadata`, '$.financial.version') AS `version`,
						JSON_UNQUOTE(JSON_EXTRACT(`parsed_metadata`, '$.financial.kind')) AS `kind`,
						JSON_UNQUOTE(JSON_EXTRACT(`parsed_metadata`, '$.financial.movement')) AS `said`,
						JSON_EXTRACT(`parsed_metadata`, '$.financial.counterWalletId') AS `counter`,
						JSON_UNQUOTE(JSON_EXTRACT(`parsed_metadata`, '$.direction')) AS `direction`,
						JSON_EXTRACT(`parsed_metadata`, '$.reading') AS `reading`
					FROM `expenses`
					WHERE `id` > done_id AND `id` <= done_id + 5000 AND `movement` IS NULL
					LIMIT 5000
				) r
			) read_rows
		) f ON f.`id` = e.`id`
		SET e.`movement_kind` = f.`movement_kind`, e.`movement` = f.`movement`, e.`counter_wallet_id` = f.`counter_wallet_id`,
			e.`parsed_metadata` = f.`parsed_metadata`, e.`updated_at` = e.`updated_at`;
		COMMIT;
		SET done_id = done_id + 5000;
	END WHILE;
END;--> statement-breakpoint
CALL `fill_ledger_movement`();--> statement-breakpoint
DROP PROCEDURE `fill_ledger_movement`;--> statement-breakpoint
SET @step = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'expenses' AND index_name = 'expenses_owner_movement_idx') > 0, 'DO 0',
	'ALTER TABLE `expenses`
		ADD INDEX `expenses_owner_movement_idx` (`user_id`,`user_type`,`movement_kind`,`counter_wallet_id`,`date`,`id`),
		DROP INDEX `expenses_owner_purpose_idx`, ADD INDEX `expenses_owner_purpose_idx` (`user_id`,`user_type`,`purpose_category_id`,`date`,`id`),
		DROP INDEX `expenses_owner_wallet_idx`, ADD INDEX `expenses_owner_wallet_idx` (`user_id`,`user_type`,`wallet_id`,`date`,`id`),
		DROP INDEX `expenses_owner_contact_idx`, ADD INDEX `expenses_owner_contact_idx` (`user_id`,`user_type`,`contact_id`,`date`,`id`),
		ALGORITHM=INPLACE, LOCK=NONE');--> statement-breakpoint
PREPARE step FROM @step;--> statement-breakpoint
EXECUTE step;--> statement-breakpoint
DEALLOCATE PREPARE step;
