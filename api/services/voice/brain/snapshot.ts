/**
 * What the assistant knows about the caller before the first word: who they are, where they are in their salary
 * cycle, today's and the cycle's spending, what is missing from the data, a few remembered things, and one
 * observation worth raising. It is small on purpose (the whole context is billed again on every turn), and every
 * number in it goes into the call's fact ledger so the assistant may say it.
 */
import { and, desc, eq } from "drizzle-orm";
import { expenses, localUsers, users } from "../../../../db/schema";
import { businessDateKey } from "../../../lib/app-time";
import { db } from "../../../queries/connection";
import { getFinanceBreakdown, getFinanceSummary, getFinanceTransactions, getProactiveInsights, getProfileSnapshot } from "../../finance-semantic-layer";
import { addMoneyPictureFacts, getMoneyPicture } from "../../finance-semantic-layer/money-picture";
import { arabicDisplayName, canonicalCategoryId } from "../../../lib/category-registry";
import { categoryName, comparableBefore } from "./tools/money-query";
import { buildCallMemoryBrief } from "../../ai-memory/call-brief";
import { getSmartProfile } from "../../user-profile-service";
import type { CallIdentity } from "../gateway/call-session";
import type { FactLedger } from "./facts";
import { honorificFor } from "./honorific";
import { lastAskedAt, nextCallQuestion, questionLine } from "./profile-questions";
import type { AdaptiveQuestion } from "../../adaptive-question-engine";
import { spellDays, spellRelativeDay } from "./spoken";
import { listCashflows, listSettlementsForSchedules } from "../../coach/cashflows";
import { addDays, occurrences } from "../../coach/schedule";
import { extractSpokenNumbers } from "./validator";

export interface CallSnapshot {
  firstName: string | null;
  title: string | null;
  text: string;
  /** The profile question the call may ask once, if any. */
  question: AdaptiveQuestion | null;
}

/** Spending lines as the user knows them: the name they gave it (or its category) and where it is filed. */
export function namedLines(
  transactions: ReadonlyArray<{ amount: number; category: string; subCategory?: string | null; description?: string | null }>,
): Array<{ label: string; value: number; filing: string }> {
  return transactions.map((tx) => ({
    label: tx.description?.trim() || categoryName(tx.category),
    value: tx.amount,
    filing: categoryName(tx.category, tx.subCategory),
  }));
}

/** How many of today's spending lines the chat's opening names (the newest first). */
const TODAY_LINES = 6;
const WEEKDAYS = ["الأحد", "الاتنين", "التلات", "الأربع", "الخميس", "الجمعة", "السبت"];

async function capture<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch {
    return null;
  }
}

async function firstNameOf(identity: CallIdentity): Promise<string | null> {
  const table = identity.userType === "oauth" ? users : localUsers;
  const [row] = await db.select({ name: table.name }).from(table).where(eq(table.id, identity.userId)).limit(1);
  const first = String(row?.name ?? "").trim().split(/\s+/)[0];
  return first && first.length <= 30 ? first : null;
}

/**
 * What the call knows about the user from earlier calls and chats, as lines the snapshot appends: the brief of
 * `buildCallMemoryBrief` (api/services/ai-memory/call-brief.ts), chosen to fit the admin's character budget: what is open
 * or due, what they asked not to be pushed on, what they told us (with the day, since it may have changed), and the last
 * call. Payday and income are the profile's and are not repeated. Exported for its test.
 */
export async function memoryBrief(identity: CallIdentity, now = new Date()): Promise<string[]> {
  const brief = await buildCallMemoryBrief({ userId: identity.userId, userType: identity.userType }, { now });
  return brief.lines;
}

async function lastRecordedDay(identity: CallIdentity): Promise<string | null> {
  const [row] = await db
    .select({ date: expenses.date })
    .from(expenses)
    .where(and(eq(expenses.userId, identity.userId), eq(expenses.userType, identity.userType)))
    .orderBy(desc(expenses.date))
    .limit(1);
  return row?.date ? businessDateKey(new Date(row.date)) : null;
}

function formatCompact(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: Number.isInteger(rounded) ? 0 : 2 });
}

/**
 * The biggest categories of a breakdown, one line each with its purposes added up («أكل برّه» and «بقالة وتموين» are
 * both أكل وشرب). Each purpose line named by its category was taken for the whole category: «الأكل الشهر ده» answered
 * the eating-out 2,981.8 of a food total of 3,946.8. A name no category knows keeps its own line and name.
 */
export function biggestCategories(items: Array<{ name: string; amount: number }>, count = 3): Array<{ name: string; amount: number }> {
  const byCategory = new Map<string, { name: string; amount: number }>();
  for (const item of items) {
    if (item.amount <= 0) continue;
    const id = canonicalCategoryId(item.name);
    const known = id !== "uncategorized";
    const key = known ? id : `uncategorized:${item.name}`;
    const line = byCategory.get(key) ?? { name: (known && arabicDisplayName(id)) || item.name, amount: 0 };
    line.amount = Math.round((line.amount + item.amount) * 100) / 100;
    byCategory.set(key, line);
  }
  return [...byCategory.values()].sort((a, b) => b.amount - a.amount).slice(0, count);
}

export async function loadCallSnapshot(
  identity: CallIdentity,
  ledger: FactLedger,
  now = new Date(),
  options: { refs?: boolean; preserveBatch?: boolean; mode?: "voice" | "text" } = {},
): Promise<CallSnapshot> {
  const textMode = options.mode === "text";
  // The coach call computes from facts by ref ("[f2]"); the standard call has no calculator and must not read refs aloud.
  const tag = (fact: { ref: string }) => (options.refs ? ` [${fact.ref}]` : "");
  const showMoney = (fact: { value: number; say: string; ref: string }) =>
    textMode ? `${formatCompact(fact.value)} جنيه${tag(fact)}` : `${fact.say}${tag(fact)}`;
  const showRate = (fact: { value: number; say: string; ref: string }) =>
    textMode ? `${formatCompact(fact.value)} جنيه/يوم${tag(fact)}` : `${fact.say}${tag(fact)}`;
  const showDays = (days: number, fact: { ref: string }) =>
    textMode ? `${days} يوم${tag(fact)}` : `${spellDays(days)}${tag(fact)}`;
  const base = { userId: identity.userId, userType: identity.userType };
  const profileSnapshot = await capture(() => getProfileSnapshot(base));
  const ctx = { ...base, salaryDay: profileSnapshot?.salaryDay };
  const todayKey = businessDateKey(now);
  const cycleInput = { period: "salary_cycle" as const };
  const before = comparableBefore(cycleInput, ctx);
  const [firstName, profile, today, cycle, memory, lastDay, insights, askedAt, commitmentWindow, top, earlier, picture, todayLines, yesterday] = await Promise.all([
    capture(() => firstNameOf(identity)),
    capture(() => getSmartProfile(identity.userId, identity.userType)),
    capture(() => getFinanceSummary(ctx, { period: "today" })),
    capture(() => getFinanceSummary(ctx, { period: "salary_cycle" })),
    // Text channels never touch `last_used_at` on every turn; only fresh voice calls mark memory brief items used.
    capture(() => buildCallMemoryBrief(base, { now, touch: !textMode }).then((brief) => brief.lines)),
    capture(() => lastRecordedDay(identity)),
    capture(() => getProactiveInsights(base, now)),
    // Chat and WhatsApp do not run the voice call's onboarding question flow.
    textMode ? Promise.resolve(null) : capture(() => lastAskedAt(identity.userId, identity.userType)),
    // Recorded commitments: tells the assistant what is actually in «التزاماتي» (versus unrecorded notes in memory)
    // and powers the upcoming-week due item without querying `scheduled_cashflows` twice.
    capture(async () => {
      const rows = await listCashflows(base);
      const dueSettlements = await listSettlementsForSchedules(base, rows, todayKey, addDays(todayKey, 7));
      return { rows, dueSettlements };
    }),
    // The questions nearly every money call asks (where it went, more than before?) answered here, each saves the
    // model a tool call and so a whole response that re-reads the context.
    // Every line, merged by category below: the breakdown names purposes, and «أكل برّه» alone is not the food total.
    capture(() => getFinanceBreakdown(ctx, { ...cycleInput, granularity: "category", limit: 40 })),
    capture(() => getFinanceSummary(ctx, before.input)),
    // Text channels open with the month picture (fixed and variable, the projection to payday, what deserves a word):
    // the chat's questions are mostly "how am I doing" and "what should I do", and its small model must not work them
    // out itself. The call keeps its shorter opening.
    textMode ? capture(() => getMoneyPicture(base, now)) : Promise.resolve(null),
    // Text channels name today's spending lines with their filing: told only "200 (1 عملية)", the chat asked whether to
    // give the details, then named a category nothing had given it («أكل وشرب» for a charger filed under تسوق).
    textMode
      ? capture(() => getFinanceTransactions(ctx, { period: "today", limit: TODAY_LINES, transactionTypes: ["expense"] }))
      : Promise.resolve(null),
    // «وامبارح؟» comes right after today; without the figure the chat said nothing was recorded.
    textMode ? capture(() => getFinanceSummary(ctx, { period: "yesterday" })) : Promise.resolve(null),
  ]);
  const cashflows = commitmentWindow?.rows ?? null;
  const dueSoon = commitmentWindow
    ? occurrences(commitmentWindow.rows, commitmentWindow.dueSettlements, todayKey, addDays(todayKey, 7), todayKey)
    : null;

  const weekday = WEEKDAYS[new Date(`${todayKey}T12:00:00Z`).getUTCDay()];
  const title = honorificFor(profile?.basicInfo?.profession as string | undefined);
  const lines: string[] = [`النهارده ${weekday} ${todayKey} بتوقيت القاهرة.`];
  if (firstName) lines.push(`اسم المستخدم: ${firstName}.${title ? ` اللقب المناسب: ${title}.` : ""}`);

  const batch = options.preserveBatch ? Math.max(0, ledger.currentBatch() - 1) : ledger.nextBatch();
  const addSnap = (fact: Parameters<FactLedger["add"]>[0]) => ledger.add({ ...fact, batch });
  if (today && textMode && !today.expenseCount) lines.push("النهارده مفيش مصروف متسجل لسه.");
  else if (today) {
    const fact = addSnap({ id: "snapshot_today", label: "مصروف النهارده", value: today.totalExpense, source: "snapshot", exact: true });
    lines.push(`مصروف النهارده المسجّل: ${showMoney(fact)} (${today.expenseCount} عملية).`);
    const listed = namedLines(todayLines?.transactions ?? []);
    if (listed.length) {
      const named = listed.map(({ label, value, filing }, index) => {
        const line = addSnap({ id: `snapshot_today_tx_${index}`, label, value, source: "snapshot", exact: true });
        return `${label} ${showMoney(line)} (${filing})`;
      });
      const more = today.expenseCount - listed.length;
      lines.push(`عمليات النهارده (الاسم، المبلغ، التصنيف المتسجل): ${named.join("، ")}${more > 0 ? `، و${more} غيرهم` : ""}.`);
    }
  }
  if (yesterday && !yesterday.expenseCount) lines.push("امبارح مفيش مصروف متسجل.");
  else if (yesterday) {
    const fact = addSnap({ id: "snapshot_yesterday", label: "مصروف امبارح", value: yesterday.totalExpense, source: "snapshot", exact: true });
    lines.push(`مصروف امبارح المسجّل: ${showMoney(fact)} (${yesterday.expenseCount} عملية).`);
  }
  if (cycle) {
    const fact = addSnap({ id: "snapshot_cycle", label: "مصروف الدورة", value: cycle.totalExpense, source: "snapshot", exact: true });
    const daysLeft = Math.max(0, cycle.period.daysTotal - cycle.period.daysElapsed);
    const left = addSnap({
      id: "snapshot_days_left", label: cycle.period.isSalaryCycle ? "أيام فاضلة على المرتب" : "أيام فاضلة على آخر الشهر",
      value: daysLeft, unit: "days", source: "snapshot", say: spellDays(daysLeft),
    });
    lines.push(
      cycle.period.isSalaryCycle
        ? `المصروف في الدورة دي (من يوم المرتب ${cycle.period.salaryDay}، مش من أول الشهر): ${showMoney(fact)}، وفاضل ${showDays(daysLeft, left)} على المرتب الجاي.`
        : `مصروف الشهر ده: ${showMoney(fact)}، وفاضل ${showDays(daysLeft, left)} على آخر الشهر.`,
    );
    // The average of everything spent mixes a month's bills into every day; the picture below says it apart.
    if (!picture && cycle.totalExpense > 0 && cycle.period.daysElapsed > 0) {
      const average = addSnap({
        id: "snapshot_daily_average",
        label: "متوسط المصروف في اليوم",
        value: cycle.dailyAverageExpense,
        unit: "EGP/day",
        source: "snapshot",
      });
      lines.push(`متوسط المصروف في اليوم من أول الفترة: ${showRate(average)}.`);
    }
    const biggest = biggestCategories(top?.items ?? []);
    if (biggest.length) {
      const named = biggest.map(({ name, amount }, index) => {
        const fact = addSnap({ id: `snapshot_top_${index}`, label: `مصروف ${name} في الفترة`, value: amount, source: "snapshot" });
        return `${name} ${showMoney(fact)}`;
      });
      lines.push(`أكبر بنود الصرف في الفترة: ${named.join("، ")}${top?.partial ? " (محسوب من جزء من العمليات)" : ""}.`);
    }
    if (earlier && earlier.transactionCount > 0) {
      const then = addSnap({ id: "snapshot_before", label: `المصروف في ${before.label}`, value: earlier.totalExpense, source: "snapshot" });
      // The difference too: asked "more than last month?", the model worked it out in its head and was off.
      const gap = cycle.totalExpense - earlier.totalExpense;
      const diff = addSnap({ id: "snapshot_before_gap", label: "فرق المصروف عن الفترة اللي قبلها", value: Math.abs(gap), source: "snapshot" });
      lines.push(
        `للمقارنة، ${before.label}: ${showMoney(then)}؛ يعني ${gap > 0 ? "أكتر" : gap < 0 ? "أقل" : "زي"} الفترة دي ${gap === 0 ? "" : `بـ ${showMoney(diff)}`}.`.replace(/\s+\./, "."),
      );
    }
    if (cycle.totalIncome > 0) {
      const income = addSnap({ id: "snapshot_cycle_income", label: "دخل الدورة", value: cycle.totalIncome, source: "snapshot", exact: true });
      lines.push(`الدخل المسجّل في العمليات خلال الفترة: ${showMoney(income)}.`);
    }
  }
  if (picture) {
    lines.push(
      ...addMoneyPictureFacts(
        picture,
        ledger,
        (fact) =>
          fact.unit === "months"
            ? `${Math.round(fact.value)} شهر${tag(fact)}`
            : fact.unit === "EGP/day"
              ? showRate(fact)
              : fact.unit === "EGP/month"
                ? `${formatCompact(Math.round(fact.value))} جنيه/شهر${tag(fact)}`
                : showMoney(fact),
        batch,
      ),
    );
  }
  const statedIncome = profileSnapshot?.monthlyIncome ?? 0;
  if (statedIncome > 0 && Math.abs(statedIncome - (cycle?.totalIncome ?? 0)) >= 1) {
    const profileInc = addSnap({
      id: "snapshot_profile_income",
      label: "المرتب الشهري المتوقع في البروفايل",
      value: statedIncome,
      source: "snapshot",
      metric: "income",
      exact: true,
    });
    lines.push(`المرتب المتوقع في البروفايل (غير العمليات المسجلة): ${showMoney(profileInc)}.`);
  }
  if (lastDay && lastDay !== todayKey) {
    lines.push(`آخر مصروف متسجل كان ${spellRelativeDay(lastDay, todayKey)}؛ ممكن يكون فيه صرف ماتسجلش.`);
  } else if (!lastDay) {
    lines.push("لسه مفيش ولا مصروف متسجل.");
  }
  if (cashflows) {
    const activeOut = cashflows.filter((item) => item.status === "active" && item.direction === "out" && !item.parentId);
    if (activeOut.length) {
      const names = activeOut
        .slice(0, 6)
        .map((item) => (item.startDay ? item.title : `${item.title} (من غير ميعاد)`))
        .join("، ");
      const more = activeOut.length > 6 ? ` و${activeOut.length - 6} غيرهم` : "";
      lines.push(`الالتزامات المتسجلة في التطبيق (التزاماتي): ${names}${more}.`);
    } else {
      lines.push("مفيش التزامات متسجلة في التطبيق (التزاماتي) لحد دلوقتي.");
    }
  }
  const due = (dueSoon ?? [])
    .filter((item) => item.direction === "out" && item.status !== "paid" && item.status !== "skipped")
    .sort((a, b) => a.dueDay.localeCompare(b.dueDay))[0];
  if (due) {
    lines.push(`التزام جاي قريب: ${due.title} ${spellRelativeDay(due.dueDay, todayKey)}${due.status === "overdue" ? " (ميعاده عدّى)" : ""}.`);
  }
  const insight = insights?.[0];
  if (insight) {
    for (const fact of insight.facts ?? []) {
      if (typeof fact.value === "number") addSnap({ id: `insight_${fact.id}`, label: fact.label, value: fact.value, source: "snapshot" });
    }
    lines.push(`ملاحظة تستاهل تتقال لو جت مناسبة: ${insight.title}.`);
  }
  if (memory?.length) {
    lines.push("--- من ذاكرة كلام سابق (ملاحظات بس — مش متسجلة في التزامات التطبيق ولا في حساباته): ---");
    for (const line of memory) {
      lines.push(line);
      // What the user told us before may be said back ("بتحوش خمس آلاف كل شهر"); it is theirs, not a wrong number.
      for (const number of extractSpokenNumbers(line)) ledger.noteUserValue(number.value);
    }
  }
  const question = !textMode && profile ? nextCallQuestion(profile.onboardingAnswers ?? {}, askedAt ?? null, now) : null;
  if (question) {
    lines.push(`حاجة لسه التطبيق مايعرفهاش (اسألها مرة واحدة بس، لما يخلص اللي كلّمك عشانه): ${questionLine(question)}.`);
  }
  return { firstName, title, text: lines.join("\n"), question };
}
