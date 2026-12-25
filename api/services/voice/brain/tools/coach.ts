/**
 * The coach call's follow-up: what is due and free until payday, the plan the user agreed to and how it is going,
 * and the drafts that save a plan, mark a step, set a reminder or record a commitment. Every write is a draft behind
 * the consent gate (api/services/voice/brain/drafts.ts) and runs through api/services/coach, the same code the plan
 * screen uses. Amounts in a draft must be ones the call read, computed or heard from the user.
 */
import type { CaptureWalletKind } from "../../../../../contracts/capture";
import { businessDateKey, parseBusinessInstant } from "../../../../lib/app-time";
import { CASHFLOW_KINDS, createCashflow, listCashflows, position, resolveCashflowContact, settle, updateCashflow, type CashflowKind } from "../../../coach/cashflows";
import { brandedTitle, commitmentBrand } from "../../../coach/commitment-brand";
import { acceptPlan, activePlan, cancelReminder, setReminder, setStepStatus, STEP_KINDS, type StepKind } from "../../../coach/plans";
import { addDays, daysBetween, isCalendarDay } from "../../../coach/schedule";
import { getCategoryTotal, getFinanceBreakdown } from "../../../finance-semantic-layer/resolvers";
import type { ToolRunOutcome } from "../../gateway/call-session";
import type { Draft } from "../drafts";
import type { FactUnit } from "../facts";
import { spellAmount } from "../spoken";
import { canonicalCategoryId, comparableArabic } from "../../../../lib/category-registry";
import { isTextChannel, num, str, type ToolContext } from "./types";

function formatMoneyForChannel(amount: number, ctx: ToolContext): string {
  if (isTextChannel(ctx)) {
    const rounded = Math.round(amount * 100) / 100;
    return `${rounded.toLocaleString("en-US", { maximumFractionDigits: Number.isInteger(rounded) ? 0 : 2 })} جنيه`;
  }
  return spellAmount(amount, { exact: true }).text;
}

const ARABIC_MONTHS = [
  "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
  "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
];

/** Formats YYYY-MM-DD in natural Arabic («9 ديسمبر» or «9 ديسمبر 2026») so RTL cards never scramble ISO digits. */
function formatArabicDay(dayKey: string, todayKey: string): string {
  const parts = dayKey.split("-");
  if (parts.length !== 3) return dayKey;
  const [year, monthStr, dayStr] = parts;
  const month = ARABIC_MONTHS[Number(monthStr) - 1];
  const dayNum = Number(dayStr);
  if (!month || !Number.isFinite(dayNum)) return dayKey;
  return year === todayKey.slice(0, 4) ? `${dayNum} ${month}` : `${dayNum} ${month} ${year}`;
}

type Fact = { label: string; value: number; unit?: FactUnit; exact?: boolean };
type Answer = (built: { title: string; facts: Fact[]; extra?: Record<string, unknown>; coverage?: string; cardCoverage?: string | null }, label: string) => ToolRunOutcome;

/** Fields exposed to the model: `amount` unifies budget limit, goal target, wallet balance & commitment amount. */
export const COACH_FIELDS_SCHEMA = {
  type: "object",
  description: "Cairo YYYY-MM-DD; `amount` = target/limit/balance/commitment EGP.",
  properties: {
    title: { type: "string" },
    goal: { type: "string" },
    kind: { type: "string" },
    direction: { type: "string", enum: ["in", "out"] },
    amount: { type: "number" },
    recurrence: { type: "string", enum: ["once", "weekly", "monthly", "yearly"] },
    start_day: { type: "string" },
    end_day: { type: "string" },
    certainty: { type: "string", enum: ["confirmed", "estimated"] },
    budget_id: { type: "integer" },
    paused: { type: "boolean" },
    cashflow_id: { type: "integer" },
    due_day: { type: "string" },
    expense_id: { type: "integer" },
    goal_id: { type: "integer" },
    wallet_id: { type: "integer" },
    category: { type: "string" },
    provider: { type: "string" },
    last_four: { type: "string" },
    account_kind: { type: "string", enum: ["cash", "bank", "debit", "credit"] satisfies CaptureWalletKind[] },
    owed: { type: "number" },
    status: { type: "string", enum: ["active", "completed", "cancelled"] },
    contact_id: { type: "integer" },
    contact_name: { type: "string" },
    step_id: { type: "integer" },
    at: { type: "string", description: "YYYY-MM-DDTHH:mm Cairo" },
    review_day: { type: "string" },
    evidence_refs: { type: "array", items: { type: "string" } },
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          kind: { type: "string" },
          amount_per_day: { type: "number" },
          amount: { type: "number" },
          category: { type: "string" },
          due_day: { type: "string" },
        },
        required: ["title", "kind"],
      },
    },
  },
};

const STATUS: Record<string, string> = { paid: "اتدفع", partial: "اتدفع جزء", due: "لسه", overdue: "فات ميعاده", unconfirmed: "مش معروف اتدفع ولا لأ" };

/** money_query commitments: what is due, what may come in, and what is free until the next payday. */
/**
 * The budget a spoken category names («ميزانية الأكل»), among the user's own, so «قلل ميزانية الأكل لألف وخمسمية» is one
 * tool call: on gemini-4-live at MINIMAL, reading the budgets first and then drafting was often left at the read (the
 * model asked «أنزّلها؟» with no draft behind it). Words and budgets meet on the category registry's id.
 */
async function budgetByCategory(
  ctx: ToolContext,
  words: string | undefined,
): Promise<{ id: number; title: string } | { refuse: string } | undefined> {
  if (!words) return undefined;
  const want = canonicalCategoryId(words);
  const budgets = await ctx.app.listBudgets(ctx.identity).catch(() => []);
  const same = budgets.filter((budget) =>
    canonicalCategoryId(budget.category ?? budget.title) === want || canonicalCategoryId(budget.title) === want);
  if (same.length === 1) return { id: same[0].id, title: same[0].title };
  if (!same.length)
    return { refuse: `مفيش ميزانية للبند ده. الموجود: ${budgets.map((b) => b.title).join("، ") || "ولا ميزانية"}. لو عايز يعمل واحدة جديدة استخدم budget_create.` };
  return { refuse: `فيه أكتر من ميزانية للبند ده: ${same.map((b) => `${b.title} (budget_id ${b.id})`).join("، ")}. اسأله أنهي واحدة.` };
}

export async function commitmentsAnswer(ctx: ToolContext, answer: Answer): Promise<ToolRunOutcome> {
  const user = { userId: ctx.identity.userId, userType: ctx.identity.userType };
  const cash = await position(user, ctx.now());
  const next = cash.occurrences.filter((o) => o.status !== "paid").slice(0, 6);
  const facts: Fact[] = [
    ...(cash.wallets.known ? [{ label: "اللي في المحافظ زي ما اتسجل", value: cash.wallets.total }] : []),
    { label: "اللي عليك لحد القبض ولسه مادفعتوش", value: cash.duesKnown },
    ...(cash.freeBeforeIncome !== null ? [{ label: "الفاضل بعد الالتزامات لحد القبض (من غير أي دخل جاي)", value: cash.freeBeforeIncome }] : []),
    ...(cash.incomeConfirmed ? [{ label: "دخل مؤكد جاي قبل القبض", value: cash.incomeConfirmed }] : []),
    ...(cash.incomeEstimated ? [{ label: "دخل متوقع مش مؤكد", value: cash.incomeEstimated }] : []),
    { label: cash.untilIsPayday ? "أيام لحد القبض" : "أيام لحد آخر الشهر", value: cash.days, unit: "days" },
  ];
  const unmarkedTitles = [...new Set(cash.unmarked.map((o) => o.title))].join("، ");
  const staleCutoff = addDays(cash.today, -7);
  const hasOldBalance = Boolean(cash.wallets.oldestObservedDay && cash.wallets.oldestObservedDay < staleCutoff);
  const caveats = [
    cash.wallets.known === 0 ? "مفيش رصيد متسجل فالفاضل مش معروف. متقولش رقم للفاضل، واطلب منه رصيده." : null,
    cash.wallets.unknownAge ? `${cash.wallets.unknownAge} محفظة مش معروف اتسجل امتى رصيدها.` : null,
    hasOldBalance
      ? `في رصيد قديم من يوم ${cash.wallets.oldestObservedDay}.` : null,
    cash.duesUnknownAmount.length ? `مبلغ مش معروف: ${cash.duesUnknownAmount.map((o) => o.title).join("، ")}.` : null,
    cash.duesUnconfirmed.length ? `مش متأكد اتدفع ولا لأ: ${cash.duesUnconfirmed.map((o) => `${o.title} (${o.dueDay})`).join("، ")}.` : null,
    cash.unmarked.length ? `${cash.unmarked.length} ميعاد أقدم محدش قال اتدفع ولا لأ (مش محسوبة): ${unmarkedTitles}.` : null,
    cash.undated.length ? `من غير ميعاد (مش محسوبة): ${cash.undated.map((u) => u.title).join("، ")}.` : null,
    cash.incomeEstimated ? "الدخل المتوقع مش داخل في الفاضل، قوله لوحده بـ«لو وصل»." : null,
  ].filter(Boolean);
  const cardNotes = [
    cash.wallets.known === 0 ? "مفيش رصيد متسجل، فالمتاح لحد القبض مش معروف." : null,
    cash.wallets.unknownAge ? "فيه محفظة مش معروف آخر تحديث لرصيدها إمتى." : null,
    hasOldBalance
      ? `آخر تحديث لرصيد محفظة كان يوم ${formatArabicDay(cash.wallets.oldestObservedDay!, cash.today)}.` : null,
    cash.duesUnknownAmount.length ? `التزامات مبلغها مش محدد: ${cash.duesUnknownAmount.map((o) => o.title).join("، ")}.` : null,
    cash.duesUnconfirmed.length
      ? `التزامات ميعادها فات ولسه ما اتأكدش دفعها: ${cash.duesUnconfirmed.map((o) => `${o.title} (${formatArabicDay(o.dueDay, cash.today)})`).join("، ")}.` : null,
    cash.unmarked.length ? `فيه مواعيد أقدم من غير علامة اتدفعت ولا لأ، ومش محسوبة: ${unmarkedTitles}.` : null,
    cash.undated.length ? `مش محسوبة لأن ميعادها مش محدد: ${cash.undated.map((u) => u.title).join("، ")}.` : null,
    cash.incomeEstimated ? "الدخل المتوقع مش داخل في رقم المتاح." : null,
  ].filter(Boolean);
  return answer({
    title: cash.untilIsPayday ? "لحد القبض" : "لحد آخر الشهر",
    facts,
    extra: {
      until: cash.until,
      ...(next.length
        ? {
            due: next.map((o) => ({
              what: o.title,
              day: o.dueDay,
              left: o.remaining,
              state: STATUS[o.status],
              id: o.cashflowId,
              ...(o.contactId != null ? { contact_id: o.contactId } : {}),
              ...(o.contactName ? { person: o.contactName } : {}),
            })),
          }
        : {}),
    },
    coverage: caveats.length ? caveats.join(" ") : undefined,
    cardCoverage: cardNotes.length ? cardNotes.join("\n") : null,
  }, cash.untilIsPayday ? `لحد القبض (${cash.until})` : `لحد ${cash.until}`);
}

/** money_query plan: the plan the user agreed to, its steps, and how each measurable one is going since then. */
export async function planAnswer(ctx: ToolContext, answer: Answer): Promise<ToolRunOutcome> {
  const user = { userId: ctx.identity.userId, userType: ctx.identity.userType };
  const plan = await activePlan(user);
  if (!plan) return { response: { ok: true, plan: null, say: "مفيش خطة متفق عليها. متعملش خطة غير لو المستخدم عايز." } };
  const today = businessDateKey(ctx.now());
  const since = plan.acceptedAt ? businessDateKey(new Date(plan.acceptedAt)) : today;
  const days = Math.max(1, daysBetween(since, today) + 1);
  const finance = { userId: user.userId, userType: user.userType, salaryDay: await ctx.salaryDay() };
  const period = { period: "custom" as const, startDate: since, endDate: today };
  const facts: Fact[] = [];
  const progress: Array<Record<string, unknown>> = [];
  const [stepTotals, byDay] = await Promise.all([
    Promise.all(
      plan.steps.map(async (step) => {
        const target = step.target ?? {};
        const perDay = typeof target.amountPerDay === "number" ? target.amountPerDay : null;
        const category = typeof target.category === "string" ? target.category : null;
        if (step.kind === "spending_limit" && perDay && category) {
          const spent = await getCategoryTotal(finance, category, period);
          return { step, perDay, category, spent };
        }
        return { step, perDay: null, category: null, spent: null };
      }),
    ),
    // A day with nothing recorded is not a day of no spending: said apart, never counted as keeping to the plan.
    getFinanceBreakdown(finance, { ...period, granularity: "day", limit: 30 }),
  ]);
  for (const { step, perDay, category, spent } of stepTotals) {
    if (perDay && category && spent) {
      facts.push(
        { label: `المتفق عليه في اليوم: ${step.title}`, value: perDay, unit: "EGP/day" },
        { label: `الفعلي في اليوم من ساعة الاتفاق: ${category}`, value: Math.round(spent.totalExpense / days), unit: "EGP/day" },
      );
      progress.push({ step: step.title, id: step.id, status: step.status, spent: spent.totalExpense, days });
    } else {
      progress.push({
        step: step.title,
        id: step.id,
        status: step.status,
        ...(step.dueDay ? { due: step.dueDay } : {}),
        ...(step.reminderStatus === "scheduled" && step.remindAt ? { reminder: step.remindAt } : {}),
      });
    }
  }
  const recordedDays = byDay.items.filter((item) => item.count > 0).length;
  return answer({
    title: plan.title,
    facts,
    extra: {
      plan: { title: plan.title, goal: plan.goal, since, review: plan.reviewDay, agreed_on: plan.evidence.slice(0, 4) },
      steps: progress,
      days_without_records: Math.max(0, days - recordedDays),
    },
    coverage: days - recordedDays > 0
      ? `فيه ${days - recordedDays} يوم من ساعة الاتفاق مفيهمش أي مصروف متسجل: ممكن ماتسجلش، مش لازم يكون التزم. اسأل قبل ما تحكم.`
      : undefined,
    cardCoverage: days - recordedDays > 0
      ? `فيه ${days - recordedDays} يوم من بداية الخطة من غير عمليات متسجلة.`
      : null,
  }, `من ${since}`);
}

// ─── Drafts ─────────────────────────────────────────────────────────

export const COACH_ACTIONS = [
  "plan_save", "step_done", "reminder_set", "reminder_cancel", "commitment_add", "commitment_paid", "commitment_stop", "budget_update",
] as const;
export type CoachAction = (typeof COACH_ACTIONS)[number];

export type CoachDraftPayload =
  | { op: "plan_save"; plan: Parameters<typeof acceptPlan>[1] }
  | { op: "step_done"; stepId: number }
  | { op: "reminder_set"; stepId: number; at: string }
  | { op: "reminder_cancel"; stepId: number }
  | { op: "commitment_add"; cashflow: Parameters<typeof createCashflow>[1] }
  | { op: "commitment_paid"; cashflowId: number; dueDay: string; expenseId: number | null; amount: number | null }
  | { op: "commitment_stop"; cashflowId: number; status: "ended" | "paused" }
  | { op: "budget_update"; budgetId: number; monthlyLimit?: number; status?: "active" | "paused" };

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const day = (value: unknown) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);

/** An amount a draft may carry: one the call read or computed, or one the user said. */
function knownAmount(ctx: ToolContext, value: unknown): number | null | "unknown" {
  const amount = num(value);
  if (amount === undefined) return null;
  return amount > 0 && ctx.ledger.allows(amount, false) ? amount : "unknown";
}

type Built = { payload: CoachDraftPayload; title: string; lines: Array<{ label: string; amount?: number; detail?: string }> } | { refuse: string; choices?: Array<{ contact_id: number; name: string; relation: string | null }> };

function planDraft(fields: Record<string, unknown>, ctx: ToolContext): Built {
  const title = str(fields.title, 160);
  const rawSteps = Array.isArray(fields.steps) ? fields.steps.map(record).slice(0, 6) : [];
  if (!title || !rawSteps.length) return { refuse: "الخطة محتاجة اسم وخطوة واحدة على الأقل اتفقتوا عليها." };
  const steps = [];
  for (const raw of rawSteps) {
    const stepTitle = str(raw.title, 200);
    const kind = (STEP_KINDS as readonly string[]).includes(String(raw.kind)) ? (String(raw.kind) as StepKind) : "other";
    const perDay = knownAmount(ctx, raw.amount_per_day);
    const amount = knownAmount(ctx, raw.amount);
    if (!stepTitle) return { refuse: "كل خطوة محتاجة وصف." };
    if (perDay === "unknown" || amount === "unknown") return { refuse: "فيه مبلغ في الخطة مش من الحسبة ولا من كلام المستخدم. احسبه بـ calculate أو اسأل عنه." };
    steps.push({
      title: stepTitle,
      kind,
      target: { ...(perDay ? { amountPerDay: perDay } : {}), ...(amount ? { amount } : {}), ...(str(raw.category, 60) ? { category: str(raw.category, 60) } : {}) },
      dueDay: day(raw.due_day),
    });
  }
  const evidence = (Array.isArray(fields.evidence_refs) ? fields.evidence_refs : [])
    .map((ref) => ctx.ledger.byRef(String(ref)))
    .filter((fact): fact is NonNullable<typeof fact> => Boolean(fact))
    .slice(0, 6)
    .map((fact) => ({ label: fact.label, value: fact.value }));
  return {
    payload: {
      op: "plan_save",
      plan: { title, goal: str(fields.goal, 300) ?? null, steps, reviewDay: day(fields.review_day), source: ctx.channel && ctx.channel !== "voice" ? "chat" : "voice", callId: ctx.identity.callId, evidence },
    },
    title: `خطة: ${title}`,
    lines: steps.map((step) => ({ label: step.title, ...(typeof step.target.amountPerDay === "number" ? { amount: step.target.amountPerDay, detail: "في اليوم" } : {}) })),
  };
}

/** The commitment kind of a catalog entry, for a commitment the model sent as "other" (decision 0074). */
const KIND_OF_ENTRY: Readonly<Record<string, CashflowKind>> = {
  service: "subscription", club: "subscription", telecom: "bill", insurance: "bill", installment: "installment",
};

async function cashflowDraft(fields: Record<string, unknown>, ctx: ToolContext): Promise<Built> {
  const said = str(fields.title, 120);
  const saidKind = (CASHFLOW_KINDS as readonly string[]).includes(String(fields.kind)) ? (String(fields.kind) as CashflowKind) : "other";
  // «اعمل لي اشتراك تشات جي بي تي» is the catalog's ChatGPT, with its logo and filing: the draft carries the entry, and
  // a title that was only the name becomes the catalog's name, so the person hears what will be saved (decision 0074).
  const brand = said && fields.direction !== "in" ? await commitmentBrand(saidKind, said) : null;
  const kind = saidKind === "other" && brand ? KIND_OF_ENTRY[brand.entry.kind] ?? saidKind : saidKind;
  const title = said && brand ? brandedTitle(kind, said, brand) : said;
  const amount = knownAmount(ctx, fields.amount);
  const recurrence = ["once", "weekly", "monthly", "yearly"].includes(String(fields.recurrence)) ? String(fields.recurrence) : null;
  // Said to the model, not the user: the evaluation's model put the whole sentence in `words`, was refused, and asked
  // the user whether a dated debt repeats. One date with no repetition is `once`; ask only what the user never said.
  if (!title || !recurrence) {
    return {
      refuse:
        "ابعت commitment_add تاني والتفاصيل في fields: title (لمين أو على إيه)، amount، recurrence (once لو ميعاد واحد زي " +
        "«يوم 15 الشهر الجاي»، أو weekly / monthly / yearly لو قال إنه بيتكرر)، start_day بصيغة YYYY-MM-DD. اسأل المستخدم بس عن حاجة ماقالهاش.",
    };
  }
  if (amount === "unknown") return { refuse: "المبلغ ده مش من كلام المستخدم. اسأله عن المبلغ." };
  const direction = fields.direction === "in" ? "in" : "out";
  if ([fields.start_day, fields.end_day].some((value) => value != null && (typeof value !== "string" || !isCalendarDay(value)))) return { refuse: "ميعاد الالتزام مش يوم موجود. راجع التاريخ قبل المسودة." };
  const startDay = day(fields.start_day);
  if (startDay && day(fields.end_day) && String(fields.end_day) < startDay) return { refuse: "نهاية الالتزام قبل بدايته. راجع الميعاد." };
  const name = str(fields.contact_name, 255);
  const id = fields.contact_id == null ? undefined : num(fields.contact_id);
  if (fields.contact_id != null && (!id || !Number.isSafeInteger(id) || id < 1)) return { refuse: "رقم الشخص مش صحيح. هاته من بيانات الدين، ماتخمنوش." };
  const resolved = name || id ? await resolveCashflowContact({ userId: ctx.identity.userId, userType: ctx.identity.userType }, { id, name }) : { contact: null };
  if (resolved.error) return { refuse: resolved.error, ...(resolved.choices ? { choices: resolved.choices } : {}) };
  const contact = resolved.contact;
  // Unknown people have no id yet: retain their name in the schedule title, not just the transient preview.
  const savedTitle = !contact && name && !title.includes(name) ? `${title} (${name})` : title;
  if (savedTitle.length > 120) return { refuse: "اسم الالتزام طويل. اختار وصف أقصر يحتفظ باسم الشخص." };
  const personDetail = contact ? `، الشخص: ${contact.name}${contact.relation ? ` (${contact.relation})` : ""}` : name ? `، ${name} مش مرتبط بجهة اتصال متسجلة` : "";
  return {
    payload: {
      op: "commitment_add",
      cashflow: {
        kind, direction, title: savedTitle, amount, recurrence: recurrence as "monthly", startDay, endDay: day(fields.end_day),
        certainty: fields.certainty === "estimated" ? "estimated" : "confirmed", source: ctx.channel && ctx.channel !== "voice" ? "chat" : "voice",
        contactId: contact?.id ?? null, catalogSlug: brand?.slug ?? null,
      },
    },
    title: direction === "in" ? `دخل جاي: ${savedTitle}` : `التزام: ${savedTitle}`,
    lines: [{
      label: savedTitle,
      ...(amount ? { amount } : {}),
      detail: `${startDay ? `من ${startDay}` : "الميعاد مش معروف"}${personDetail}${brand && savedTitle !== brand.entry.name ? `، ${brand.entry.name}` : ""}${fields.certainty === "estimated" ? "، تقديري" : ""}`,
    }],
  };
}

/** change_draft for the coach's actions; null for any other action. */
export async function coachDraft(action: string, fields: Record<string, unknown>, ctx: ToolContext): Promise<Built | null> {
  const stepId = num(fields.step_id);
  switch (action) {
    case "plan_save":
      return planDraft(fields, ctx);
    case "commitment_add":
      return cashflowDraft(fields, ctx);
    case "step_done":
      return stepId ? { payload: { op: "step_done", stepId }, title: "خطوة اتعملت", lines: [{ label: str(fields.title, 200) ?? "الخطوة" }] } : { refuse: "أنهي خطوة؟ هاتها من money_query plan." };
    case "reminder_cancel":
      return stepId ? { payload: { op: "reminder_cancel", stepId }, title: "إلغاء التذكير", lines: [{ label: str(fields.title, 200) ?? "التذكير" }] } : { refuse: "أنهي تذكير؟" };
    case "reminder_set": {
      const at = str(fields.at, 25);
      if (!stepId || !at || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(at)) return { refuse: "محتاج الخطوة وميعاد التذكير (اليوم والساعة)." };
      const instant = parseBusinessInstant(at);
      if (Number.isNaN(instant.getTime()) || instant.getTime() <= ctx.now().getTime()) return { refuse: "ميعاد التذكير لازم يكون بعد دلوقتي." };
      return { payload: { op: "reminder_set", stepId, at: instant.toISOString() }, title: "تذكير جوه التطبيق", lines: [{ label: str(fields.title, 200) ?? "الخطوة", detail: at.replace("T", " الساعة ") }] };
    }
    case "budget_update": {
      const byCategory = num(fields.budget_id) === undefined ? await budgetByCategory(ctx, str(fields.category, 60)) : undefined;
      if (byCategory && "refuse" in byCategory) return byCategory;
      const budgetId = num(fields.budget_id) ?? byCategory?.id;
      if (!budgetId) return { refuse: "أنهي ميزانية؟ ابعت category بكلام المستخدم، أو budget_id من money_query budgets." };
      const limit = knownAmount(ctx, fields.limit ?? fields.amount ?? fields.monthlyLimit);
      if (limit === "unknown") return { refuse: "الحد الجديد لازم يكون رقم قاله المستخدم." };
      const status = fields.paused === true ? "paused" as const : fields.paused === false ? "active" as const : undefined;
      if (limit === null && !status) return { refuse: "عايز تغير الحد ولا توقفها ولا ترجعها؟" };
      const name = str(fields.title, 120) ?? (byCategory ? `ميزانية ${byCategory.title.replace(/^ميزانية\s+/, "")}` : "الميزانية");
      return {
        payload: { op: "budget_update", budgetId, ...(limit !== null ? { monthlyLimit: limit } : {}), ...(status ? { status } : {}) },
        title: status === "paused" ? "إيقاف ميزانية" : status === "active" ? "تشغيل ميزانية تاني" : "تعديل حد الميزانية",
        lines: [{ label: name, ...(limit !== null ? { amount: limit, detail: "في الشهر" } : {}) }],
      };
    }
    case "commitment_stop": {
      // «شيله من الالتزامات», «لغيت اشتراك كلود»: the commitment ends (or pauses) through the screen's own update. The
      // chat used to offer «علّمه مدفوع» instead, which records a payment that never happened (2026-12-17).
      const user = { userId: ctx.identity.userId, userType: ctx.identity.userType };
      const active = (await listCashflows(user)).filter((row) => row.status === "active" && !row.parentId);
      const byId = num(fields.cashflow_id);
      const wanted = str(fields.title, 120);
      const matches = byId
        ? active.filter((row) => row.id === byId)
        : wanted
          ? active.filter((row) => comparableArabic(row.title).includes(comparableArabic(wanted)) || comparableArabic(wanted).includes(comparableArabic(row.title)))
          : [];
      if (matches.length !== 1) {
        return {
          refuse: matches.length
            ? `فيه أكتر من التزام بالاسم ده: ${matches.map((row) => row.title).join("، ")}. اسأله أنهي واحد.`
            : `مش لاقي التزام نشط بالاسم ده. الالتزامات النشطة: ${active.map((row) => row.title).join("، ") || "مفيش"}.`,
        };
      }
      const status = fields.paused === true ? ("paused" as const) : ("ended" as const);
      return {
        payload: { op: "commitment_stop", cashflowId: matches[0].id, status },
        title: status === "paused" ? "إيقاف التزام مؤقتاً" : "إنهاء التزام",
        lines: [{ label: matches[0].title, detail: status === "paused" ? "مش هيتحسب لحد ما يرجع" : "مش هيتحسب تاني في اللي عليك" }],
      };
    }
    case "commitment_paid": {
      const cashflowId = num(fields.cashflow_id);
      const dueDay = day(fields.due_day);
      const amount = knownAmount(ctx, fields.amount);
      if (!cashflowId || !dueDay) return { refuse: "أنهي التزام وأنهي ميعاد؟ هاتهم من money_query commitments." };
      if (amount === "unknown") return { refuse: "المبلغ ده مش من كلام المستخدم." };
      return {
        payload: { op: "commitment_paid", cashflowId, dueDay, expenseId: num(fields.expense_id) ?? null, amount },
        title: "تسديد التزام",
        lines: [{ label: str(fields.title, 120) ?? "الالتزام", ...(amount ? { amount } : {}), detail: `ميعاد ${dueDay}` }],
      };
    }
    default:
      return null;
  }
}

/** The key a commitment is kept under: its draft's, so confirming the same draft again saves it once. */
export function commitmentRequestId(draft: Draft, ctx: Pick<ToolContext, "identity">): string {
  return `vc:${ctx.identity.callId}:${draft.id}`.slice(0, 64);
}

/** Runs a confirmed coach draft; its message is what the call says was done. */
export async function executeCoachDraft(draft: Draft, ctx: ToolContext): Promise<string> {
  const user = { userId: ctx.identity.userId, userType: ctx.identity.userType };
  const payload = draft.payload as CoachDraftPayload;
  switch (payload.op) {
    case "plan_save": {
      const saved = await acceptPlan(user, payload.plan, ctx.now());
      return saved.replaced ? "اتحفظت الخطة الجديدة مكان القديمة" : "اتحفظت الخطة";
    }
    case "step_done":
      await setStepStatus(user, payload.stepId, "done", "user", ctx.now());
      return "اتعلمت الخطوة إنها اتعملت";
    case "reminder_set":
      await setReminder(user, payload.stepId, new Date(payload.at), ctx.now());
      return "اتظبط التذكير جوه التطبيق";
    case "reminder_cancel":
      await cancelReminder(user, payload.stepId);
      return "اتلغى التذكير";
    case "commitment_add": {
      // Through the commitments screen's procedure (plan feature, active limit, filing, contacts), with the draft's
      // key: the same commitment confirmed twice in one call is saved once.
      const c = payload.cashflow;
      const debtToPerson = c.kind === "debt" && c.contactId && c.amount;
      if (!debtToPerson && !c.startDay) {
        // A commitment whose date the user does not know yet: the screen's form needs a date, so it is kept as an
        // undated schedule row (listed, never counted) until they give one.
        await createCashflow(user, { ...c, clientRequestId: commitmentRequestId(draft, ctx) });
        return `اتسجل ${c.direction === "in" ? "الدخل الجاي" : "الالتزام"}: ${c.title}`;
      }
      await ctx.app.createCommitment(ctx.identity, {
        kind: c.kind,
        direction: c.direction,
        title: c.title,
        contactId: c.contactId ?? null,
        catalogSlug: c.catalogSlug ?? null,
        clientRequestId: commitmentRequestId(draft, ctx),
        ...(debtToPerson
          ? { shape: "balance", totalAmount: c.amount, repayment: c.startDay ? "once" : "flexible", startDay: c.startDay }
          : { shape: "recurring", amount: c.amount, amountVaries: !c.amount, recurrence: c.recurrence, startDay: c.startDay, endDay: c.endDay ?? null }),
      });
      return `اتسجل ${c.direction === "in" ? "الدخل الجاي" : "الالتزام"}: ${c.title}`;
    }
    case "budget_update": {
      await ctx.app.updateBudget(ctx.identity, payload.budgetId, {
        ...(payload.monthlyLimit !== undefined ? { monthlyLimit: payload.monthlyLimit } : {}),
        ...(payload.status ? { status: payload.status } : {}),
      });
      if (payload.status === "paused") return "الميزانية وقفت";
      if (payload.status === "active") return "الميزانية رجعت تشتغل";
      return `حد الميزانية بقى ${formatMoneyForChannel(payload.monthlyLimit ?? 0, ctx)} في الشهر`;
    }
    case "commitment_stop": {
      await updateCashflow(user, payload.cashflowId, { status: payload.status });
      return payload.status === "paused" ? "الالتزام وقف مؤقتاً" : "الالتزام اتشال من التزاماتك";
    }
    case "commitment_paid": {
      const done = await settle(user, { cashflowId: payload.cashflowId, dueDay: payload.dueDay, expenseId: payload.expenseId, amount: payload.amount });
      return `اتسجل إن ${formatMoneyForChannel(done.amount, ctx)} اتدفعوا للميعاد ده`;
    }
  }
}
