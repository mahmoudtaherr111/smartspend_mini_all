CREATE TABLE `ledger_commitment_jobs` (
	`expense_id` int NOT NULL,
	`user_id` int NOT NULL,
	`user_type` varchar(50) NOT NULL,
	`next_attempt_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `ledger_commitment_jobs_expense_id` PRIMARY KEY(`expense_id`)
);
--> statement-breakpoint
CREATE INDEX `ledger_commitment_jobs_owner` ON `ledger_commitment_jobs` (`user_id`,`user_type`);--> statement-breakpoint
CREATE INDEX `ledger_commitment_jobs_ready` ON `ledger_commitment_jobs` (`next_attempt_at`,`expense_id`);