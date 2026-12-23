ALTER TABLE `whatsapp_inbound` ADD `batch_id` int;--> statement-breakpoint
ALTER TABLE `whatsapp_inbound` ADD `next_attempt_at` datetime;--> statement-breakpoint
ALTER TABLE `whatsapp_inbound` ADD `answer` json;