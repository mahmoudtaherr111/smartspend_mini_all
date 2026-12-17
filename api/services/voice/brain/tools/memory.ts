/**
 * memory: what the user said in earlier calls and chats, and what they ask the call to remember or forget.
 * It uses the app's one AI memory (`ai_memory_items`, `retrieveMemoryContext`), never a store of its own, and it
 * refuses to keep age or gender (the owner's decision), however the user phrases it.
 */
import { and, desc, eq, gt, inArray, isNull, ne, or } from "drizzle-orm";
import { aiMemoryEmbeddings, aiMemoryItems } from "../../../../../db/schema";
import { db } from "../../../../queries/connection";
import { businessDateKey } from "../../../../lib/app-time";
import { invalidateMemoryUserCache } from "../../../ai-memory";
import { recallMemory } from "../../../ai-memory/call-brief";
import { routedValue } from "../../../ai-memory/profile-route";
import { readSlot, slotExpiry } from "../../../ai-memory/slots";
import {
  forgetConversationSummaries,
  putMemory,
  withMemoryOwnerLock,
} from "../../../ai-memory/slot-store";
import { forgetInPendingCalls } from "../../post-call";
import { contentHash } from "../../../ai-memory/text-utils";
import type { ToolRunOutcome } from "../../gateway/call-session";
import { getSmartProfile } from "../../../user-profile-service";
import { AGE_OR_GENDER } from "../never-kept";
import { callQuestion, checkedAnswer } from "../profile-questions";
import { extractSpokenNumbers } from "../validator";
import { isTextChannel, num, str, type ToolContext, type VoiceTool } from "./types";

async function search(query: string, ctx: ToolContext): Promise<ToolRunOutcome> {
  // The one recall of the store (decision 0071): it leaves out what has passed its end and marks what it returned as
  // used, so the caps keep what the user actually relies on. On live voice calls, cap vector-embedding wait at 250ms
  // so the caller never sits through 700ms of silence when lexical recall already answered.
  const recalled = await recallMemory(
    ctx.identity,
    query,
    4,
    isTextChannel(ctx) ? {} : { embeddingTimeoutMs: 250 },
  );
  const found = recalled.map((item) => ({ memory_id: item.memoryId, text: item.text, date: item.date }));
  // Numbers the user told us before may be repeated back.
  for (const item of found) for (const number of extractSpokenNumbers(item.text)) ctx.ledger.noteUserValue(number.value);
  return {
    response: found.length
      ? { ok: true, found, say: "ده اللي فاكره. لو مش متأكد إنه لسه صح، اسأل." }
      : { ok: true, found: [], say: "مفيش حاجة محفوظة عن ده. قول كده بوضوح ومتألفش." },
  };
}

async function remember(
  fact: string,
  ctx: ToolContext,
  rawSlot?: unknown,
): Promise<ToolRunOutcome> {
  if (AGE_OR_GENDER.test(fact)) {
    return { response: { ok: false, error: "not_kept", say: "السن والنوع مش بنحفظهم. قول كده بلطف في جملة." } };
  }
  const content = fact.replace(/\s+/g, " ").trim().slice(0, 300);
  const slot = readSlot(rawSlot);
  const now = ctx.now();
  const until = slot ? slotExpiry(slot.slot, now) : null;
  const metadata = {
    source: ctx.channel && ctx.channel !== "voice" ? ctx.channel : "voice",
    callId: ctx.identity.callId,
    explicit: true,
    day: businessDateKey(now),
    ...(slot ? { slot: slot.slot } : {}),
    ...(until ? { validUntil: until.toISOString() } : {}),
  };
  // A request the user dropped (the model cancelled the call, or it ran out of time) writes nothing.
  ctx.signal.throwIfAborted();
  // What the user says now is the slot's current value: an older one is replaced, not kept beside it.
  const memoryType = slot?.kind === "refusal" ? "refusal" : slot?.kind === "followup" ? "followup" : slot?.kind === "profile" || slot?.kind === "life" ? "fact" : slot?.kind === "goal" ? "plan" : "preference";
  // Payday and monthly income go to the profile, not to a note (decision 0071), and the profile decides the periods.
  const routed = slot ? routedValue(slot.slot, content) : null;
  let stored = false;
  await withMemoryOwnerLock(ctx.identity, async (tx) => {
    ctx.signal.throwIfAborted();
    stored = await putMemory(
      tx,
      ctx.identity,
      {
    userId: ctx.identity.userId,
    userType: ctx.identity.userType,
    memoryType,
    content,
    contentHash: contentHash(content),
    importance: 75,
    status: "active",
    metadata,
  },
      now,
    );
  });
  await invalidateMemoryUserCache(ctx.identity.userId, ctx.identity.userType).catch(() => undefined);
  if (routed) {
    const field = routed.route.key === "salary_day" ? "يوم القبض" : "الدخل الشهري";
    return {
      response: {
        ok: true,
        kept_as: "profile",
        field: routed.route.key,
        value: routed.value,
        // Before, this said "a note only, counted nowhere", while the profile, and with it the month's periods, changed.
        say: stored
          ? `${field} اتحدّث في ملفه، والحسابات بتمشي عليه من دلوقتي. قول كده في جملة قصيرة.`
          : `${field} ده موجود في ملفه بالفعل. قول كده في جملة قصيرة.`,
      },
    };
  }
  // A memory is a note: an amount in it is counted nowhere (not in commitments, debts or the month's rest), so the
  // model must not call it recorded, and the coach can offer the ledger's own place for money owed on a date.
  if (extractSpokenNumbers(content).some((number) => number.money)) {
    return {
      response: {
        ok: true,
        kept_as: "note",
        say: ctx.coach
          ? "اتحفظت ملاحظة بس، مش داخلة في أي حساب. متقولش «سجلت». لو ده مبلغ عليه أو ليه بميعاد أو بيتكرر، اعرض تسجله التزام (change_draft commitment_add) بالمبلغ والميعاد اللي قالهم."
          : "اتحفظت ملاحظة بس، مش داخلة في أي حساب. قول إنك هتفتكرها، ومتقولش إنها اتسجلت.",
      },
    };
  }
  return { response: { ok: true, say: "قول إنك هتفتكر ده في جملة قصيرة." } };
}

async function forget(
  memoryId: number,
  ctx: ToolContext,
): Promise<ToolRunOutcome> {
  const scope = and(
    eq(aiMemoryItems.id, memoryId),
    eq(aiMemoryItems.userId, ctx.identity.userId),
    eq(aiMemoryItems.userType, ctx.identity.userType),
  );
  const [item] = await db.select({ id: aiMemoryItems.id, content: aiMemoryItems.content }).from(aiMemoryItems).where(scope).limit(1);
  if (!item) return { response: { ok: false, error: "not_found", say: "مالقيتش الحاجة دي. دوّر بـ search الأول." } };
  ctx.signal.throwIfAborted();
  // Forgetting deletes the memory and its search vector; nothing of it is kept behind a status.
  await withMemoryOwnerLock(ctx.identity, async (tx) => {
    ctx.signal.throwIfAborted();
    await forgetInPendingCalls(ctx.identity, String(item.content ?? ""), tx);
    await forgetConversationSummaries(tx, ctx.identity);
    await tx.delete(aiMemoryItems).where(scope);
    await tx
      .delete(aiMemoryEmbeddings)
      .where(
        and(
    eq(aiMemoryEmbeddings.memoryItemId, memoryId),
    eq(aiMemoryEmbeddings.userId, ctx.identity.userId),
    eq(aiMemoryEmbeddings.userType, ctx.identity.userType),
  ),
      );
  });
  await invalidateMemoryUserCache(ctx.identity.userId, ctx.identity.userType).catch(() => undefined);
  // The words of this call may hold it too: the summary after the call is told to leave it out.
  ctx.forgotten?.push(String(item.content ?? ""));
  return { response: { ok: true, say: "قول إنك نسيتها، ومتستخدمهاش تاني في المكالمة دي." } };
}

/** The user answered (or declined) the profile question from the call's facts. */
async function answer(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolRunOutcome> {
  const key = str(args.key, 80) ?? "";
  const question = callQuestion(key);
  if (!question) return { response: { ok: false, error: "unknown_question", say: "اسأل بس السؤال اللي في CALL FACTS." } };
  ctx.signal.throwIfAborted();
  if (args.skip === true) {
    await ctx.app.answerProfileQuestion(ctx.identity, key, undefined, true);
    return { response: { ok: true, say: "قول مفيش مشكلة في كلمتين، ومتسألش تاني." } };
  }
  const value = checkedAnswer(question, args.value);
  if (value === null) {
    return { response: { ok: false, error: "unclear_answer", say: "الإجابة مش واضحة: اسأل تاني بشكل أبسط، أو سيبها." } };
  }
  await ctx.app.answerProfileQuestion(ctx.identity, key, value, false);
  return { response: { ok: true, saved: { key, value }, say: "قول إنك حفظتها في كلمتين، وإنه يقدر يغيرها من ملفه في الإعدادات." } };
}

/** Cleanly trims text on a word boundary so list items never end mid-word. */
function trimClean(text: string, max = 110): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.55 ? cut.slice(0, space) : cut).trim() + "…";
}

/** "إنت عارف عني إيه؟": the profile the app keeps and the latest durable facts remembered (never call summaries). */
async function list(ctx: ToolContext): Promise<ToolRunOutcome> {
  const { userId, userType } = ctx.identity;
  const [profile, rows] = await Promise.all([
    getSmartProfile(userId, userType),
    db
      .select({ content: aiMemoryItems.content })
      .from(aiMemoryItems)
      .where(
        and(
          eq(aiMemoryItems.userId, userId),
          eq(aiMemoryItems.userType, userType),
          eq(aiMemoryItems.status, "active"),
          inArray(aiMemoryItems.section, ["profile", "thread", "boundary", "note"]),
          ne(aiMemoryItems.memoryType, "summary"),
          // A declined offer or a follow-up past its end is not known any more (the nightly pass retires it later).
          or(isNull(aiMemoryItems.validUntil), gt(aiMemoryItems.validUntil, ctx.now())),
        ),
      )
      .orderBy(desc(aiMemoryItems.updatedAt))
      .limit(8),
  ]);
  const fi = profile.financialInfo ?? {};
  const known = Object.fromEntries(Object.entries({
    job: profile.basicInfo?.profession,
    payday: fi.salaryDay,
    income: fi.averageMonthlyIncome,
    goal: fi.primaryGoal,
    debt_monthly: fi.monthlyDebtPayment,
  }).filter(([, value]) => value !== undefined && value !== null && value !== ""));
  for (const value of [fi.averageMonthlyIncome, fi.monthlyDebtPayment]) if (typeof value === "number") ctx.ledger.noteUserValue(value);
  return {
    response: {
      ok: true,
      profile: known,
      remembered: rows.map((row) => trimClean(String(row.content), 110)),
      say: "لخّص في جملتين أهم اللي تعرفه، وقوله إنه يقدر يشوف كل حاجة ويمسحها من «ذاكرة المساعد» في «مركز AI».",
    },
  };
}

const BASE_MEMORY_PROPERTIES = {
  query: { type: "string", description: "For search" },
  fact: { type: "string", description: "Short sentence, for remember" },
  slot: {
    type: "string",
    description:
      "Optional for remember (replaces old): income.payday, income.monthly, housing.rent, preference.detail, goal:<topic>, refusal:<topic>, followup:<topic>",
  },
  memory_id: { type: "integer", description: "From search, for forget" },
};

export const memoryTool: VoiceTool = {
  declaration: {
    name: "memory",
    description: "search past notes, remember a fact, forget by memory_id, list known facts, or answer the CALL FACTS question (key, value/skip).",
    parameters: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["search", "remember", "forget", "list", "answer"] },
        ...BASE_MEMORY_PROPERTIES,
        key: { type: "string", description: "Question key, for answer" },
        value: { type: "string", description: "Answer value (number, boolean, or option(s))" },
        skip: { type: "boolean", description: "Skip question, for answer" },
      },
      required: ["op"],
    },
  },
  async run(args, ctx) {
    const op = String(args.op ?? "search");
    if (op === "remember") {
      const fact = str(args.fact, 300);
      return fact ? remember(fact, ctx, args.slot) : { response: { ok: false, error: "missing_fact" } };
    }
    if (op === "list") return list(ctx);
    if (op === "answer") return answer(args, ctx);
    if (op === "forget") {
      const memoryId = num(args.memory_id);
      return memoryId ? forget(Math.floor(memoryId), ctx) : { response: { ok: false, error: "missing_memory_id", say: "دوّر الأول بـ search." } };
    }
    return search(str(args.query, 200) ?? "", ctx);
  },
};

/**
 * Memory tool without the voice-onboarding `answer` op (and its 3 params): used statically by text channels
 * (chat/WhatsApp) and by voice calls whose user has no pending profile question. Saves ~90 schema tokens/turn.
 */
export const memoryToolNoAnswer: VoiceTool = {
  declaration: {
    name: "memory",
    description: "search past notes, remember a fact, forget by memory_id, or list known facts.",
    parameters: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["search", "remember", "forget", "list"] },
        ...BASE_MEMORY_PROPERTIES,
      },
      required: ["op"],
    },
  },
  run: memoryTool.run,
};
