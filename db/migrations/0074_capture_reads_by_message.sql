ALTER TABLE `capture_ai_reservations` ADD `signal_id` int;--> statement-breakpoint
ALTER TABLE `capture_ai_reservations` ADD `imported` boolean DEFAULT false NOT NULL;