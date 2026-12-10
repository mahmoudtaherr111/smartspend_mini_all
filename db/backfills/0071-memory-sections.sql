-- Backfill for decision 0071 (memory sections). NOT a migration: drizzle ignores this folder.
--
-- The schema change itself is in db/schema.ts (ai_memory_items: section, valid_until, last_used_at and two indexes).
-- When the migration for it is generated (once, after the branches merge), append these two statements to it, each
-- after a `--> statement-breakpoint` line, so the rows that exist get their section and end date.
--
-- api/services/ai-memory/sections.ts#sectionOf is the same rule in code; tests/memory-sections.test.ts runs this file
-- against rows of every kind and holds the two together (needs MySQL: npm run test:db). valid_until is read from
-- metadata.validUntil, which was written as UTC; the hours of skew do not matter for thirty-day end dates.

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
END;

UPDATE `ai_memory_items`
SET `valid_until` = STR_TO_DATE(LEFT(JSON_UNQUOTE(JSON_EXTRACT(`metadata`, '$.validUntil')), 19), '%Y-%m-%dT%H:%i:%s')
WHERE JSON_UNQUOTE(JSON_EXTRACT(`metadata`, '$.validUntil')) REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}';
