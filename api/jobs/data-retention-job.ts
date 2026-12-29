import { db } from "../queries/connection";
import { sql } from "drizzle-orm";

export interface RetentionPolicy {
  tableName: string;
  class: "E" | "G" | "D";
  retainDays: number;
  dateColumn: string;
  whereClause?: string;
  /** Expand/contract deployment: skip newly introduced optional tables until their migration is installed. */
  optionalTable?: boolean;
  rollupBefore?: () => Promise<void>;
  customCleanup?: (dryRun: boolean) => Promise<number>;
  description: string;
}

export interface TablePruneResult {
  table: string;
  class: string;
  prunedCount: number;
  durationMs: number;
  dryRun: boolean;
  rolledUp?: boolean;
}

export interface DataRetentionJobResult {
  dryRun: boolean;
  totalPruned: number;
  results: TablePruneResult[];
  durationMs: number;
}

/** Rows one statement touches, so no lock is held for long; the loop goes on until a statement finds fewer. */
const CHUNK = 5_000;

async function repeatUntilDone(statement: () => Promise<unknown>): Promise<number> {
  let total = 0;
  for (;;) {
    const [result] = (await statement()) as [{ affectedRows?: number }];
    const affected = Number(result?.affectedRows ?? 0);
    total += affected;
    if (affected < CHUNK) return total;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Pre-deletion rollup: Aggregate AI token ledgers into ai_cost_monthly before purging raw rows.
 * Idempotent: Marks processed rows inside an ACID transaction so retries or failed deletes do not double accumulated values.
 */
async function rollupAiTokensBeforePrune(cutoffDateStr: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      INSERT INTO ai_cost_monthly (
        user_id,
        user_type,
        billing_period,
        channel,
        provider_slug,
        model_id,
        total_tokens,
        prompt_tokens,
        completion_tokens,
        cost_usd,
        cost_egp,
        call_count
      )
      SELECT
        user_id,
        user_type,
        billing_period,
        channel,
        provider_slug,
        model_id,
        COALESCE(SUM(total_tokens), 0) AS total_tokens,
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(cost_usd), 0.00000000) AS cost_usd,
        COALESCE(SUM(cost_egp), 0.000000) AS cost_egp,
        COUNT(*) AS call_count
      FROM ai_token_ledgers
      WHERE created_at < ${cutoffDateStr}
        AND (metadata IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.rolled_up')) IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.rolled_up')) != 'true')
      GROUP BY user_id, user_type, billing_period, channel, provider_slug, model_id
      ON DUPLICATE KEY UPDATE
        total_tokens = total_tokens + VALUES(total_tokens),
        prompt_tokens = prompt_tokens + VALUES(prompt_tokens),
        completion_tokens = completion_tokens + VALUES(completion_tokens),
        cost_usd = cost_usd + VALUES(cost_usd),
        cost_egp = cost_egp + VALUES(cost_egp),
        call_count = call_count + VALUES(call_count)
    `);

    await tx.execute(sql`
      UPDATE ai_token_ledgers
      SET metadata = JSON_SET(COALESCE(metadata, JSON_OBJECT()), '$.rolled_up', 'true')
      WHERE created_at < ${cutoffDateStr}
        AND (metadata IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.rolled_up')) IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.rolled_up')) != 'true')
    `);
  });
}

/**
 * Pre-deletion rollup: Aggregate ad clicks into ad_stats_daily before purging.
 * Idempotent: Uses GREATEST so retries or failed deletes do not double accumulated values.
 */
async function rollupAdClicksBeforePrune(cutoffDateStr: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO ad_stats_daily (
      ad_id,
      day,
      clicks,
      impressions
    )
    SELECT
      ad_id,
      DATE(created_at) AS day,
      COUNT(*) AS clicks,
      0 AS impressions
    FROM ad_clicks
    WHERE created_at < ${cutoffDateStr}
    GROUP BY ad_id, DATE(created_at)
    ON DUPLICATE KEY UPDATE
      clicks = GREATEST(ad_stats_daily.clicks, VALUES(clicks))
  `);
}

/**
 * Declarative Retention Policies for Ephemeral and Telemetry Tables (§3.7 / Phase 4)
 */
export const RETENTION_POLICIES: RetentionPolicy[] = [
  {
    tableName: "classification_logs",
    class: "E",
    retainDays: 90,
    dateColumn: "created_at",
    description: "Classification telemetry logs. Heavy JSON traces nullified after 30 days.",
    customCleanup: async (dryRun: boolean) => {
      // Lighten 30-day old logs by nulling out heavy reasoning trace & ai_result
      if (dryRun) return 0;
      const cutoff30 = new Date(Date.now() - 30 * 24 * 3600 * 1000);
      return repeatUntilDone(() => db.execute(sql`
        UPDATE classification_logs
        SET reasoning_trace_light = NULL, ai_result = NULL
        WHERE created_at < ${cutoff30}
          AND (reasoning_trace_light IS NOT NULL OR ai_result IS NOT NULL)
        LIMIT ${sql.raw(String(CHUNK))}
      `));
    },
  },
  {
    tableName: "ai_token_ledgers",
    class: "E",
    retainDays: 90,
    dateColumn: "created_at",
    description: "Raw AI token ledger rows. Rolled up into ai_cost_monthly before deletion.",
    rollupBefore: async () => {
      const cutoff90 = new Date(Date.now() - 90 * 24 * 3600 * 1000)
        .toISOString()
        .slice(0, 19)
        .replace("T", " ");
      await rollupAiTokensBeforePrune(cutoff90);
    },
  },
  {
    tableName: "capture_signals",
    class: "E",
    retainDays: 30,
    dateColumn: "created_at",
    description:
      "Bank and wallet notifications read as transactions (redacted text and the reader's fields). A recorded one lives on in the ledger; one never answered is forgotten (decision 0028).",
  },
  { tableName: "capture_questions", class: "E", retainDays: 30, dateColumn: "created_at", optionalTable: true, description: "Optional post-save purpose questions, never a condition for saving money" },
  { tableName: "scheduled_job_runs", class: "E", retainDays: 14, dateColumn: "started_at", optionalTable: true, description: "When each background job ran, how long it took and whether it failed" },
  { tableName: "capture_ai_days", class: "D", retainDays: 60, dateColumn: "created_at", optionalTable: true, description: "Capture-only resource reservations and aggregate budgets" },
  { tableName: "capture_drop_days", class: "E", retainDays: 90, dateColumn: "created_at", optionalTable: true, description: "How many messages of each bank were dropped as one-time codes, by day; no message, no person" },
  { tableName: "capture_ai_accounts", class: "D", retainDays: 60, dateColumn: "created_at", optionalTable: true, description: "Capture-only resource reservations and aggregate budgets" },
  { tableName: "capture_ai_reservations", class: "D", retainDays: 60, dateColumn: "created_at", optionalTable: true, description: "Capture-only resource reservations and aggregate budgets" },
  { tableName: "recording_requests", class: "D", retainDays: 60, dateColumn: "created_at", optionalTable: true, description: "Logical recording requests and month-scoped token reservations" },
  {
    tableName: "capture_ai_jobs",
    class: "D",
    retainDays: 7,
    whereClause: "status = 'done' AND (outcome IS NULL OR (outcome NOT LIKE 'waiting_%' AND outcome NOT LIKE 'expired_%' AND outcome <> 'invalid_reply'))",
    dateColumn: "created_at",
    description: "Captured messages the model read (or could not) and the notice it left for the phone (decision 0031).",
  },
  {
    tableName: "capture_samples",
    class: "E",
    retainDays: 365,
    dateColumn: "created_at",
    optionalTable: true,
    description: "Redacted bank messages kept with the message_samples consent to build a reader without a model (plan v7 §8). The period awaits the lawyer.",
  },
  {
    tableName: "capture_ai_jobs",
    class: "D",
    retainDays: 30,
    whereClause: "status = 'done' AND (outcome LIKE 'waiting_%' OR outcome LIKE 'expired_%' OR outcome = 'invalid_reply')",
    dateColumn: "created_at",
    description: "A read still waiting for its missing evidence (the pound value, the fee relation), or a message nobody could read: kept as long as its signal, 30 days.",
  },
  {
    tableName: "capture_events",
    class: "E",
    retainDays: 30,
    dateColumn: "created_at",
      whereClause: "status IN ('review', 'waiting')",
    description: "A captured payment nobody answered in 30 days: its signals are gone, so it is forgotten too (decision 0029).",
  },
  {
    tableName: "capture_events",
    class: "E",
    retainDays: 60,
    dateColumn: "created_at",
    whereClause: "status = 'held'",
    description: "A payment held over the free monthly limit and not released by an upgrade within two months (decision 0028).",
  },
  {
    tableName: "capture_events",
    class: "E",
    retainDays: 400,
    dateColumn: "created_at",
    description: "Answered captured payments: the keys refunds and late signals are matched on, no message text (decision 0029).",
  },
  {
    tableName: "user_analytics",
    class: "E",
    retainDays: 30,
    dateColumn: "created_at",
    whereClause: "event NOT LIKE 'ai_cost_%'",
    description: "Pure product telemetry events.",
  },
  {
    tableName: "user_analytics",
    class: "E",
    retainDays: 90,
    dateColumn: "created_at",
    whereClause: "event LIKE 'ai_cost_%'",
    description: "AI cost events (recordAICostMetric), kept as long as the token ledger they sit beside.",
  },
  {
    tableName: "whatsapp_messages",
    class: "E",
    retainDays: 90,
    dateColumn: "created_at",
    description: "WhatsApp messages we sent and what happened to them (decision 0038); the recipient's number is cleared after 30 days.",
    customCleanup: async (dryRun: boolean) => {
      if (dryRun) return 0;
      const cutoff30 = new Date(Date.now() - 30 * 24 * 3600 * 1000);
      return repeatUntilDone(() => db.execute(sql`
        UPDATE whatsapp_messages SET recipient = NULL
        WHERE created_at < ${cutoff30} AND recipient IS NOT NULL
        LIMIT ${sql.raw(String(CHUNK))}
      `));
    },
  },
  {
    tableName: "whatsapp_inbound",
    class: "E",
    retainDays: 30,
    dateColumn: "created_at",
    description: "Messages people sent the business number (decision 0078); their words and number are cleared once handled.",
  },
  {
    tableName: "notification_logs",
    class: "E",
    retainDays: 90,
    dateColumn: "sent_at",
    description: "Notification dispatch history for rate-limit and deduplication.",
  },
  {
    tableName: "notification_sends",
    class: "E",
    retainDays: 400,
    dateColumn: "created_at",
    description: "Messages an admin sent to many people, with what became of each.",
  },
  {
    tableName: "in_app_notifications",
    class: "E",
    retainDays: 180,
    dateColumn: "created_at",
    description: "The app's notification inbox, which shows the latest ones.",
  },
  {
    tableName: "ad_impressions",
    class: "E",
    retainDays: 30,
    dateColumn: "created_at",
    description: "Ad views: only today's are counted, for the daily cap (api/ads-router.ts).",
  },
  {
    tableName: "commitment_reminders",
    class: "E",
    retainDays: 400,
    dateColumn: "sent_at",
    description: "Which reminder of which due date was sent, so none is sent twice.",
  },
  {
    tableName: "commitment_questions",
    class: "D",
    retainDays: 400,
    dateColumn: "created_at",
    // «None of them» is the only record that a payment is not of a debt, which is read when the debt is stopped
    // (`claimRepayments`), however many years later: it stays as long as the payment does.
    whereClause: "status <> 'open' AND (answer IS NULL OR answer <> 'none' OR NOT EXISTS (SELECT 1 FROM `expenses` e WHERE e.`id` = `commitment_questions`.`expense_id`"
      + " AND e.`user_id` = `commitment_questions`.`user_id` AND e.`user_type` = `commitment_questions`.`user_type`))",
    description: "Answered or skipped questions about a commitment's payment, except a payment said to be of none.",
  },
  {
    tableName: "ad_clicks",
    class: "E",
    retainDays: 90,
    dateColumn: "created_at",
    description: "Ad click events. Rolled up into ad_stats_daily before deletion.",
    rollupBefore: async () => {
      const cutoff90 = new Date(Date.now() - 90 * 24 * 3600 * 1000)
        .toISOString()
        .slice(0, 19)
        .replace("T", " ");
      await rollupAdClicksBeforePrune(cutoff90);
    },
  },
  {
    tableName: "api_key_errors",
    class: "E",
    retainDays: 30,
    dateColumn: "created_at",
    whereClause: "resolved = 1",
    description: "Resolved API key error alerts.",
  },
  {
    tableName: "api_key_errors",
    class: "E",
    retainDays: 90,
    dateColumn: "created_at",
    whereClause: "resolved = 0",
    description: "Unresolved API key errors.",
  },
  {
    tableName: "profile_learning_events",
    class: "E",
    retainDays: 180,
    dateColumn: "created_at",
    description: "AI persona evolution and learning audit events.",
  },
  {
    tableName: "voice_usage",
    class: "E",
    retainDays: 90,
    dateColumn: "created_at",
    description: "Raw voice call duration records.",
  },
  {
    tableName: "voice_line_stats",
    class: "E",
    retainDays: 60,
    dateColumn: "slot",
    optionalTable: true,
    description: "Quarter-hour counts of the call lines (decision 0087); no user in them.",
  },
  {
    tableName: "voice_calls",
    class: "E",
    retainDays: 365,
    dateColumn: "started_at",
    description: "Live voice calls: billed seconds and provider cost per call (no words).",
  },
  {
    tableName: "voice_call_incidents",
    class: "E",
    retainDays: 90,
    dateColumn: "created_at",
    description: "Structured quality incidents of live voice calls (no words).",
  },
  {
    tableName: "ai_action_audit_logs",
    class: "E",
    retainDays: 365,
    dateColumn: "created_at",
    description: "Financial action audit trail (1-year mandatory compliance).",
  },
  {
    tableName: "chat_messages",
    class: "G",
    retainDays: 90,
    dateColumn: "created_at",
    whereClause: "conversation_id IN (SELECT conversation_id FROM ai_conversation_summaries)",
    description: "Chat messages older than 90 days with existing conversation summaries.",
  },
  {
    tableName: "pending_clarifications",
    class: "D",
    retainDays: 30,
    dateColumn: "created_at",
    whereClause: "status != 'pending'",
    description: "Resolved or dismissed clarification prompts.",
  },
  {
    tableName: "pending_clarifications",
    class: "D",
    retainDays: 30,
    dateColumn: "created_at",
    whereClause: "status = 'pending'",
    description: "Unanswered clarification prompts older than 30 days are expired and removed.",
  },
  {
    tableName: "ai_pending_actions",
    class: "D",
    retainDays: 30,
    dateColumn: "expires_at",
    description: "Expired unconfirmed actions.",
  },
  {
    tableName: "auth_challenges",
    class: "D",
    retainDays: 7,
    dateColumn: "expires_at",
    description: "Expired WebAuthn/passkey challenges.",
  },
];

/**
 * Executes a chunked bounded delete loop (LIMIT 5000) with a sleep between chunks.
 */
async function chunkedDelete(
  tableName: string,
  whereCondition: string,
  chunkSize = 5000,
  pauseMs = 50,
): Promise<number> {
  let totalDeleted = 0;

  while (true) {
    const rawSql = `DELETE FROM \`${tableName}\` WHERE ${whereCondition} LIMIT ${chunkSize}`;
    const [result] = (await db.execute(sql.raw(rawSql))) as unknown as [{ affectedRows?: number }];
    const affected = Number(result?.affectedRows ?? 0);
    totalDeleted += affected;

    if (affected < chunkSize) {
      break;
    }

    if (pauseMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }

  return totalDeleted;
}

/**
 * Counts rows matching a retention policy for dry-run reports.
 */
async function countMatchingRows(
  tableName: string,
  whereCondition: string,
): Promise<number> {
  const rawSql = `SELECT COUNT(*) AS count FROM \`${tableName}\` WHERE ${whereCondition}`;
  const [rows] = (await db.execute(sql.raw(rawSql))) as unknown as [[{ count: number | string }]];
  const row = rows?.[0];
  return Number(row?.count ?? 0);
}

/**
 * Runs the data retention lifecycle job (§3.7 / §3.8).
 * Supports dry-run mode, pre-deletion rollups, chunked deletion, and detailed logging.
 */
export async function runDataRetentionJob(options: {
  dryRun?: boolean;
} = {}): Promise<DataRetentionJobResult> {
  const dryRun = Boolean(options.dryRun);
  const startTime = performance.now();
  const results: TablePruneResult[] = [];
  let totalPruned = 0;
  const failed: string[] = [];

  console.log(`[DataRetentionJob] Starting data retention run (dryRun: ${dryRun})...`);

  for (const policy of RETENTION_POLICIES) {
    const policyStart = performance.now();
    let prunedCount = 0;
    let rolledUp = false;

    try {
      if (policy.optionalTable) {
        const [tables] = await db.execute(sql`SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ${policy.tableName}`);
        if (!Array.isArray(tables) || tables.length === 0) {
          results.push({ table: policy.tableName, class: policy.class, prunedCount: 0, durationMs: 0, dryRun });
          continue;
        }
      }
      const cutoffDate = new Date(Date.now() - policy.retainDays * 24 * 3600 * 1000);
      const cutoffStr = cutoffDate.toISOString().slice(0, 19).replace("T", " ");

      let condition = `\`${policy.dateColumn}\` < '${cutoffStr}'`;
      if (policy.whereClause) {
        condition += ` AND (${policy.whereClause})`;
      }

      // 1. Run custom pre-cleanup if defined (e.g. JSON trace nullification)
      if (policy.customCleanup) {
        await policy.customCleanup(dryRun);
      }

      // 2. Perform rollup before deletion if required
      if (policy.rollupBefore && !dryRun) {
        await policy.rollupBefore();
        rolledUp = true;
      }

      // 3. Either count (dryRun) or chunk-delete
      if (dryRun) {
        prunedCount = await countMatchingRows(policy.tableName, condition);
      } else {
        prunedCount = await chunkedDelete(policy.tableName, condition, 5000, 50);
      }

      totalPruned += prunedCount;
      const durationMs = Math.round(performance.now() - policyStart);

      results.push({
        table: policy.tableName,
        class: policy.class,
        prunedCount,
        durationMs,
        dryRun,
        rolledUp,
      });

      console.log(
        `[DataRetentionJob] ${policy.tableName} (${policy.class}): ${dryRun ? "found" : "pruned"} ${prunedCount} rows in ${durationMs}ms`,
      );
    } catch (err: any) {
      failed.push(policy.tableName);
      console.error(
        `[DataRetentionJob] Error processing retention policy for ${policy.tableName}:`,
        err.message || err,
      );
    }
  }

  const durationMs = Math.round(performance.now() - startTime);
  console.log(
    `[DataRetentionJob] Completed. Total rows ${dryRun ? "eligible" : "pruned"}: ${totalPruned} across ${results.length} policies in ${durationMs}ms.`,
  );

  // The other tables were still cleaned; the run is recorded as failed so somebody looks (it failed in silence before).
  if (failed.length) throw new Error(`Data retention failed for: ${[...new Set(failed)].join(", ")}`);

  return {
    dryRun,
    totalPruned,
    results,
    durationMs,
  };
}
