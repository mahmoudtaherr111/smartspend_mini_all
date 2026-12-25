import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ accepted: [] as unknown[], reminders: [] as unknown[], settled: [] as unknown[], cashflows: [] as unknown[], updated: [] as unknown[], resolveContact: vi.fn() }));
vi.mock("../../../coach/cashflows", () => ({
  CASHFLOW_KINDS: ["rent", "bill", "subscription", "school", "installment", "debt", "gam3eya", "salary", "freelance", "other"],
  position: vi.fn(async () => ({
    today: "2026-09-15", until: "2026-09-25", untilIsPayday: true, days: 10,
    wallets: { total: 8_300, count: 2, known: 2, oldestObservedDay: "2026-09-01", unknownAge: 1 },
    duesKnown: 350, duesUnknownAmount: [{ title: "مدرسة" }], duesUnconfirmed: [{ title: "إيجار", dueDay: "2026-09-01" }],
    unmarked: [],
    undated: [{ title: "كهربا", amount: 400, direction: "out" }],
    incomeConfirmed: 1_500, incomeEstimated: 3_000, freeBeforeIncome: 7_950, freeWithConfirmedIncome: 9_450,
    occurrences: [{ cashflowId: 2, title: "نت", dueDay: "2026-09-20", remaining: 350, status: "due" }],
  })),
  createCashflow: vi.fn(async (_user, input) => { calls.cashflows.push(input); return { id: 5 }; }),
  settle: vi.fn(async (_user, input) => { calls.settled.push(input); return { id: 1, amount: 350 }; }),
  resolveCashflowContact: calls.resolveContact,
  listCashflows: vi.fn(async () => [
    { id: 61, title: "اشتراك Claude", status: "active", parentId: null },
    { id: 62, title: "Shahid", status: "active", parentId: null },
  ]),
  updateCashflow: vi.fn(async (_user, id, patch) => { calls.updated.push({ id, ...patch }); }),
}));
vi.mock("../../../coach/plans", () => ({
  STEP_KINDS: ["spending_limit", "save", "pay", "record", "review", "other"],
  activePlan: vi.fn(async () => ({
    id: 3, title: "لحد القبض", goal: "من غير سلف", status: "active", revision: 1, reviewDay: "2026-09-22",
    acceptedAt: "2026-09-10T09:00:00.000Z", evidence: [],
    steps: [{ id: 31, title: "الأكل برّه ميتين في اليوم", kind: "spending_limit", target: { amountPerDay: 200, category: "أكل وشرب" }, status: "pending", dueDay: null, doneAt: null, doneEvidence: null, remindAt: null, reminderStatus: "none" }],
  })),
  acceptPlan: vi.fn(async (_user, input) => { calls.accepted.push(input); return { id: 4, replaced: 3 }; }),
  setStepStatus: vi.fn(async () => undefined),
  setReminder: vi.fn(async (_user, stepId, at) => { calls.reminders.push({ stepId, at }); return { revision: 1 }; }),
  cancelReminder: vi.fn(async () => undefined),
}));
vi.mock("../../../finance-semantic-layer/resolvers", () => ({
  getCategoryTotal: vi.fn(async () => ({ totalExpense: 1_500, totalIncome: 0, transactionCount: 6 })),
  // Six days of the plan's six have records: the rest are days with nothing recorded.
  getFinanceBreakdown: vi.fn(async () => ({ items: [{ name: "2026-09-10", amount: 300, count: 2 }, { name: "2026-09-12", amount: 200, count: 1 }, { name: "2026-09-14", amount: 90, count: 1 }] })),
}));
vi.mock("../../../finance-semantic-layer/cache", () => ({ getFinanceCacheGen: vi.fn(async () => 1) }));
// The catalog the brand resolver reads (decision 0074), from the seed instead of MySQL.
vi.mock("../../../../lib/capture/catalog", async (original) => {
  const actual = await original<typeof import("../../../../lib/capture/catalog")>();
  const { SEED_SUBSCRIPTIONS } = await import("../../../../lib/capture/seed-subscriptions");
  const catalog = {
    version: "test", sources: [],
    subscriptions: SEED_SUBSCRIPTIONS.map((seed, index) => ({
      id: index + 1, slug: seed.slug, name: seed.name, nameAr: seed.nameAr, kind: seed.kind ?? "service", matchTokens: seed.matchTokens,
      aliases: seed.aliases ?? [], categoryId: seed.categoryId, subCategoryId: seed.subCategoryId, cycle: seed.cycle, brandColor: null,
      logoUrl: null, appPackage: null, website: null, msStoreId: null, status: "active" as const, origin: "seed" as const, adminEditedAt: null,
    })),
  };
  return { ...actual, getCaptureCatalog: vi.fn(async () => catalog) };
});
// Unit tests run without MySQL (CI has none): the waiting classifier questions come from here, empty.
vi.mock("./reports", async (original) => ({
  ...(await original<typeof import("./reports")>()),
  readPendingQuestions: vi.fn(async () => ({ count: 0, items: [] })),
  readStoredReport: vi.fn(async () => null),
}));

import { DraftBook } from "../drafts";
import { FactLedger } from "../facts";
import { moneyQueryCoach } from "./money-query";
import { cancelTool, changeDraftCoachTool, confirmTool } from "./record";
import type { ToolContext, VoiceAppCalls } from "./types";
import { SpokenNumberValidator } from "../validator";

let ctx: ToolContext;
const clock = { now: new Date("2026-09-15T10:00:00Z").getTime() };

beforeEach(() => {
  calls.accepted = [];
  calls.reminders = [];
  calls.settled = [];
  calls.cashflows = [];
  calls.resolveContact.mockReset().mockResolvedValue({ contact: null });
  clock.now = new Date("2026-09-15T10:00:00Z").getTime();
  ctx = {
    identity: { callId: "vc_coachtool0000", userId: 7, userType: "local", plan: "pro", role: "user" },
    ledger: new FactLedger(),
    drafts: new DraftBook(() => clock.now),
    app: {
      // The commitments screen's procedure; recorded like a schedule row so the assertions read the same.
      createCommitment: async (_identity: unknown, input: Record<string, unknown>) => {
        calls.cashflows.push({ ...input, amount: input.amount ?? input.totalAmount });
        return { id: 5 };
      },
    } as unknown as VoiceAppCalls,
    signal: new AbortController().signal,
    now: () => new Date(clock.now),
    salaryDay: async () => 25,
    openClarifications: [],
    coach: true,
  };
});

describe("the coach's follow-up reads", () => {
  it("gives what is free until payday with every unknown said, and income that may come kept apart", async () => {
    const result = await moneyQueryCoach.run({ metric: "commitments" }, ctx);
    expect(result.response).toMatchObject({ ok: true, until: "2026-09-25" });
    const labels = (result.response.facts as Array<{ ref: string; label: string }>).map((fact) => [
      fact.label,
      ctx.ledger.byRef(fact.ref)?.value,
    ]);
    expect(labels).toContainEqual(["الفاضل بعد الالتزامات لحد القبض (من غير أي دخل جاي)", 7_950]);
    expect(labels).toContainEqual(["دخل متوقع مش مؤكد", 3_000]);
    const coverage = String(result.response.coverage);
    for (const said of ["مدرسة", "إيجار (2026-09-01)", "كهربا", "مش معروف اتسجل امتى", "من يوم 2026-09-01", "«لو وصل»"]) expect(coverage).toContain(said);
    // The UI card carries clean Arabic lines for the user — never model instructions or raw ISO dates.
    const cardCoverage = String((result.card as { coverage?: string } | undefined)?.coverage ?? "");
    expect(cardCoverage).toContain("آخر تحديث لرصيد محفظة كان يوم 1 سبتمبر.");
    expect(cardCoverage).toContain("مش محسوبة لأن ميعادها مش محدد: كهربا.");
    expect(cardCoverage).toContain("الدخل المتوقع مش داخل في رقم المتاح.");
    expect(cardCoverage).not.toContain("«لو وصل»");
    expect(cardCoverage).not.toContain("2026-09-01");
  });

  it("measures a spending step from the day it was agreed, and says days with nothing recorded are not proof", async () => {
    const result = await moneyQueryCoach.run({ metric: "plan" }, ctx);
    const facts = result.response.facts as Array<{ ref: string; label: string }>;
    // 1,500 over the six days since 10 September.
    expect(facts.map((fact) => ctx.ledger.byRef(fact.ref)?.value)).toEqual([200, 250]);
    expect(facts.map((fact) => ctx.ledger.byRef(fact.ref)?.unit)).toEqual(["EGP/day", "EGP/day"]);
    expect(result.response).toMatchObject({ days_without_records: 3 });
    expect(String(result.response.coverage)).toContain("ممكن ماتسجلش");
    const cardCoverage = String((result.card as { coverage?: string } | undefined)?.coverage ?? "");
    expect(cardCoverage).toContain("3 يوم من بداية الخطة من غير عمليات متسجلة");
    expect(cardCoverage).not.toContain("اسأل قبل ما تحكم");
  });

  it("is refused in the standard call", async () => {
    expect((await moneyQueryCoach.run({ metric: "plan" }, { ...ctx, coach: false })).response).toMatchObject({ ok: false, error: "not_available" });
    expect((await changeDraftCoachTool.run({ action: "plan_save", fields: {} }, { ...ctx, coach: false })).response).toMatchObject({ error: "not_by_voice" });
  });
});

describe("the coach's drafts", () => {
  it("refuses impossible or reversed commitment dates before they reach a preview", async () => {
    ctx.ledger.noteUserValue(800);
    const fields = { kind: "debt", title: "خالد", amount: 800, recurrence: "once" };
    for (const dates of [{ start_day: "2026-02-30" }, { start_day: "2026-11-15", end_day: "2026-11-14" }]) {
      expect((await changeDraftCoachTool.run({ action: "commitment_add", fields: { ...fields, ...dates } }, ctx)).response.ok).toBe(false);
    }
    expect(ctx.drafts.latestPending()).toBeUndefined();
  });
  it("reads the owned contact before a debt preview and saves the link only after consent", async () => {
    calls.resolveContact.mockResolvedValue({ contact: { id: 41, name: "خالد" } });
    ctx.ledger.noteUserValue(800);
    const draft = await changeDraftCoachTool.run({ action: "commitment_add", fields: {
      kind: "debt", direction: "out", title: "رد السلفة", contact_name: "خالد", contact_id: 41, amount: 800, recurrence: "once", start_day: "2026-10-15",
    } }, ctx);
    expect(calls.resolveContact).toHaveBeenCalledWith({ userId: 7, userType: "local" }, { id: 41, name: "خالد" });
    expect(draft.card).toMatchObject({ items: [{ detail: "من 2026-10-15، الشخص: خالد" }] });
    expect(calls.cashflows).toEqual([]);
    ctx.drafts.heardAssistant(); clock.now += 1_000; ctx.drafts.heardUser("آه احفظها");
    await confirmTool.run({ draft_id: draft.response.draft_id }, ctx);
    expect(calls.cashflows).toEqual([expect.objectContaining({ contactId: 41, direction: "out", amount: 800 })]);
    // The draft's own key, so the same commitment confirmed twice in this call is saved once.
    expect((calls.cashflows[0] as { clientRequestId?: string }).clientRequestId).toMatch(new RegExp(`^vc:[^:]+:${draft.response.draft_id}$`));
  });

  it("names a coach draft's amount by its own ref", async () => {
    ctx.ledger.noteUserValue(3_000);
    const draft = await changeDraftCoachTool.run({ action: "budget_update", fields: { budget_id: 12, amount: 3_000 } }, ctx);
    const ref = String(draft.response.amount_ref);
    expect(ctx.ledger.byRef(ref)).toMatchObject({ value: 3_000 });
    expect(String(draft.response.say)).toContain(`{{${ref}}}`);
  });

  it("ends a commitment by its name after a yes, never marks it paid", async () => {
    const draft = await changeDraftCoachTool.run({ action: "commitment_stop", fields: { title: "claude" } }, ctx);
    expect(draft.card).toMatchObject({ title: "إنهاء التزام", items: [{ label: "اشتراك Claude" }] });
    expect(calls.updated).toEqual([]);
    ctx.drafts.heardAssistant(); clock.now += 1_000; ctx.drafts.heardUser("آه شيله");
    await confirmTool.run({ draft_id: draft.response.draft_id }, ctx);
    expect(calls.updated).toEqual([{ id: 61, status: "ended" }]);
    expect(calls.settled).toEqual([]);
    expect((await changeDraftCoachTool.run({ action: "commitment_stop", fields: { title: "نتفليكس" } }, ctx)).response).toMatchObject({ ok: false });
  });

  it("refuses an ambiguous contact and describes an unknown one as unlinked, never creates a person", async () => {
    ctx.ledger.noteUserValue(800);
    const fields = { kind: "debt", title: "خالد", contact_name: "خالد", amount: 800, recurrence: "once" };
    calls.resolveContact.mockResolvedValue({ error: "الاسم ده متسجل أكتر من مرة.", choices: [{ contact_id: 41, name: "خالد", relation: "صديق" }, { contact_id: 42, name: "خالد", relation: "أخ" }] });
    const ambiguous = await changeDraftCoachTool.run({ action: "commitment_add", fields }, ctx);
    expect(ambiguous.response).toMatchObject({ ok: false, say: expect.stringContaining("أكتر من مرة") });
    expect(ambiguous.response.choices).toEqual([{ contact_id: 41, name: "خالد", relation: "صديق" }, { contact_id: 42, name: "خالد", relation: "أخ" }]);
    expect(ctx.drafts.latestPending()).toBeUndefined();
    calls.resolveContact.mockResolvedValue({ contact: null });
    const unknown = await changeDraftCoachTool.run({ action: "commitment_add", fields }, ctx);
    expect(unknown.card).toMatchObject({ items: [{ detail: expect.stringContaining("مش مرتبط بجهة اتصال متسجلة") }] });
    expect(calls.cashflows).toEqual([]);
    const named = await changeDraftCoachTool.run({ action: "commitment_add", fields: { ...fields, title: "رد السلفة" } }, ctx);
    expect(named.card).toMatchObject({ title: "التزام: رد السلفة (خالد)" });
    expect(ctx.drafts.latestPending()?.payload).toMatchObject({ cashflow: { title: "رد السلفة (خالد)", contactId: null } });
  });

  it("does not turn a missing or malformed contact id into a guessed person", async () => {
    ctx.ledger.noteUserValue(800);
    const fields = { kind: "debt", title: "خالد", amount: 800, recurrence: "once" };
    for (const id of [0, -1, 1.5, "bad"]) {
      expect((await changeDraftCoachTool.run({ action: "commitment_add", fields: { ...fields, contact_id: id } }, ctx)).response.ok).toBe(false);
    }
    expect(calls.resolveContact).not.toHaveBeenCalled();
    calls.resolveContact.mockResolvedValue({ error: "الشخص ده مش موجود بالاسم والرقم دول" });
    expect((await changeDraftCoachTool.run({ action: "commitment_add", fields: { ...fields, contact_id: 88 } }, ctx)).response.ok).toBe(false);
    expect(ctx.drafts.latestPending()).toBeUndefined();
  });
  it("saves an agreed plan only with amounts the call computed or heard, after the user's yes", async () => {
    const refused = await changeDraftCoachTool.run({ action: "plan_save", fields: { title: "لحد القبض", steps: [{ title: "الأكل", kind: "spending_limit", amount_per_day: 180 }] } }, ctx);
    expect(refused.response).toMatchObject({ ok: false, say: expect.stringContaining("مش من الحسبة") });

    ctx.ledger.nextBatch();
    const daily = ctx.ledger.add({ id: "calc_daily", label: "المتاح في اليوم", value: 180, source: "computed", unit: "EGP/day" });
    const drafted = await changeDraftCoachTool.run({
      action: "plan_save",
      fields: { title: "لحد القبض", goal: "من غير سلف", steps: [{ title: "الأكل برّه", kind: "spending_limit", amount_per_day: 180, category: "أكل وشرب" }], evidence_refs: [daily.ref] },
    }, ctx);
    expect(drafted.card).toMatchObject({ kind: "draft", title: "خطة: لحد القبض", items: [{ label: "الأكل برّه", amount: 180 }] });
    expect(calls.accepted).toEqual([]);

    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه احفظها");
    const done = await confirmTool.run({ draft_id: drafted.response.draft_id }, ctx);
    expect(done.response).toMatchObject({ ok: true, done: "اتحفظت الخطة الجديدة مكان القديمة" });
    expect(calls.accepted[0]).toMatchObject({ source: "voice", evidence: [{ label: "المتاح في اليوم", value: 180 }], steps: [{ target: { amountPerDay: 180, category: "أكل وشرب" } }] });
  });

  it("sets a reminder only in the future, at Cairo's hour, and only once confirmed", async () => {
    expect((await changeDraftCoachTool.run({ action: "reminder_set", fields: { step_id: 31, at: "2026-09-14T09:00" } }, ctx)).response)
      .toMatchObject({ ok: false });
    const drafted = await changeDraftCoachTool.run({ action: "reminder_set", fields: { step_id: 31, at: "2026-09-16T09:00", title: "الأكل" } }, ctx);
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("تمام");
    await confirmTool.run({ draft_id: drafted.response.draft_id }, ctx);
    // 09:00 in Cairo (UTC+3 in September) is 06:00 UTC.
    expect(calls.reminders).toEqual([{ stepId: 31, at: new Date("2026-09-16T06:00:00.000Z") }]);
  });

  it("tells the model how to send a dated debt instead of making it ask the user whether it repeats", async () => {
    // The evaluation's call: the sentence in `words`, no fields.
    const refused = await changeDraftCoachTool.run({ action: "commitment_add", words: "أرجع لخالد التمنمية يوم خمستاشر الشهر الجاي" }, ctx);
    expect(refused.response).toMatchObject({ ok: false });
    expect(String(refused.response.say)).toMatch(/fields.*recurrence \(once لو ميعاد واحد/);
    ctx.ledger.noteUserValue(800);
    const drafted = await changeDraftCoachTool.run({
      action: "commitment_add", fields: { kind: "debt", direction: "out", title: "خالد", amount: 800, recurrence: "once", start_day: "2026-10-15" },
    }, ctx);
    expect(drafted.card).toMatchObject({ title: "التزام: خالد", items: [{ amount: 800, detail: "من 2026-10-15" }] });
  });

  it("adds a commitment with the amount the user said and no invented date", async () => {
    ctx.ledger.noteUserValue(2_500);
    const drafted = await changeDraftCoachTool.run({
      action: "commitment_add", fields: { kind: "school", direction: "out", title: "مصاريف المدرسة", amount: 2_500, recurrence: "once" },
    }, ctx);
    expect(drafted.card).toMatchObject({ items: [{ amount: 2_500, detail: "الميعاد مش معروف" }] });
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه");
    await confirmTool.run({ draft_id: drafted.response.draft_id }, ctx);
    expect(calls.cashflows[0]).toMatchObject({ amount: 2_500, startDay: null, source: "voice" });
  });

  it("saves a subscription said in pieces as the catalog's service, with its brand (decision 0074)", async () => {
    ctx.ledger.noteUserValue(1_000);
    const drafted = await changeDraftCoachTool.run({
      action: "commitment_add", fields: { kind: "subscription", direction: "out", title: "اشتراك تشات جي بي تي", amount: 1_000, recurrence: "monthly", start_day: "2026-10-01" },
    }, ctx);
    expect(drafted.card).toMatchObject({ title: "التزام: ChatGPT" });
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه");
    await confirmTool.run({ draft_id: drafted.response.draft_id }, ctx);
    expect(calls.cashflows[0]).toMatchObject({ title: "ChatGPT", catalogSlug: "chatgpt", kind: "subscription" });
  });

  it("links an installment to its company and keeps the words the person said", async () => {
    ctx.ledger.noteUserValue(1_500);
    const drafted = await changeDraftCoachTool.run({
      action: "commitment_add", fields: { kind: "other", direction: "out", title: "قسط فاليو", amount: 1_500, recurrence: "monthly", start_day: "2026-10-05" },
    }, ctx);
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه");
    await confirmTool.run({ draft_id: drafted.response.draft_id }, ctx);
    expect(calls.cashflows[0]).toMatchObject({ title: "قسط فاليو", catalogSlug: "valu", kind: "installment" });
  });

  it("links no brand to a debt to a person who shares a service's name", async () => {
    ctx.ledger.noteUserValue(800);
    const drafted = await changeDraftCoachTool.run({
      action: "commitment_add", fields: { kind: "debt", direction: "out", title: "كريم", amount: 800, recurrence: "once", start_day: "2026-10-15" },
    }, ctx);
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("آه");
    await confirmTool.run({ draft_id: drafted.response.draft_id }, ctx);
    expect((calls.cashflows[0] as { catalogSlug?: unknown }).catalogSlug ?? null).toBeNull();
  });

  it("changes a budget's limit to what the user said, or pauses and resumes it, only after consent", async () => {
    const changes: unknown[] = [];
    ctx.app = {
      ...ctx.app,
      listBudgets: async () => [
        { id: 12, status: "active", title: "أكل", category: "أكل وشرب", limit: 2_000, spent: 1_250, percent: 63, exceeded: false },
        { id: 13, status: "paused", title: "خروجات", category: "ترفيه", limit: 800, spent: 0, percent: 0, exceeded: false },
      ],
      updateBudget: async (_identity: unknown, id: number, change: unknown) => { changes.push({ id, change }); },
    } as never;
    const budgets = await moneyQueryCoach.run({ metric: "budgets" }, ctx);
    expect(budgets.response).toMatchObject({
      facts: expect.arrayContaining([expect.objectContaining({ label: "ميزانية أكل", budget_id: 12 })]),
      paused: [{ budget: "خروجات", budget_id: 13 }],
    });
    // What was spent from a budget is spending: said as spending after the read, it is not a wrong number.
    const heard = new SpokenNumberValidator(ctx.ledger);
    expect(heard.addAssistantWords("المصروف الفعلي لحد دلوقتي ألف ومتين وخمسين، والحد ألفين جنيه. ")).toBeNull();
    expect(heard.endTurn()).toBeNull();
    // Asked as a new budget (how the evaluation's model asked "أقلل ميزانية الأكل لألف وخمسمية"), it is sent to
    // budget_update with the existing budget, never added beside it.
    const unparsed = await changeDraftCoachTool.run({ action: "budget_create", words: "ميزانية الأكل ألف وخمسمية" }, ctx);
    expect(unparsed.response).toMatchObject({ ok: false });
    expect(String(unparsed.response.say)).toMatch(/أكل \(budget_id 12.*budget_update/);
    const duplicate = await changeDraftCoachTool.run({ action: "budget_create", fields: { title: "أكل", category: "أكل وشرب", monthlyLimit: 1_500 } }, ctx);
    expect(duplicate.response).toMatchObject({ ok: false, error: "budget_exists" });
    // An amount nobody said is refused; one the user said is drafted.
    expect((await changeDraftCoachTool.run({ action: "budget_update", fields: { budget_id: 12, limit: 1_700 } }, ctx)).response).toMatchObject({ ok: false });
    ctx.ledger.noteUserValue(1_500);
    const drafted = await changeDraftCoachTool.run({ action: "budget_update", fields: { budget_id: 12, limit: 1_500, title: "أكل" } }, ctx);
    expect(drafted.card).toMatchObject({ title: "تعديل حد الميزانية", items: [{ label: "أكل", amount: 1_500 }] });
    expect(changes).toEqual([]);
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    // The evaluation's reply: to a draft that is itself a change, "change it" is the yes.
    ctx.drafts.heardUser("آه غيّرها");
    expect((await confirmTool.run({ draft_id: drafted.response.draft_id }, ctx)).response).toMatchObject({ ok: true, done: "حد الميزانية بقى ألف وخمسمية في الشهر" });
    // Named by its category in the user's words, in one call: the budget is found among the user's own.
    const byWords = await changeDraftCoachTool.run({ action: "budget_update", fields: { category: "الأكل", limit: 1_500 } }, ctx);
    expect(byWords.card).toMatchObject({ title: "تعديل حد الميزانية", items: [{ label: "ميزانية أكل", amount: 1_500 }] });
    expect((await changeDraftCoachTool.run({ action: "budget_update", fields: { category: "مواصلات", limit: 1_500 } }, ctx)).response)
      .toMatchObject({ ok: false, say: expect.stringContaining("مفيش ميزانية للبند ده") });
    await cancelTool.run({ draft_id: byWords.response.draft_id }, ctx);
    const resume = await changeDraftCoachTool.run({ action: "budget_update", fields: { budget_id: 13, paused: false, title: "خروجات" } }, ctx);
    expect(resume.card).toMatchObject({ title: "تشغيل ميزانية تاني" });
    ctx.drafts.heardAssistant();
    clock.now += 1_000;
    ctx.drafts.heardUser("أيوه رجعها");
    const resumed = await confirmTool.run({ draft_id: resume.response.draft_id }, ctx);
    expect(resumed.response).toMatchObject({ ok: true, records_changed: expect.any(String) });
    expect(changes).toEqual([{ id: 12, change: { monthlyLimit: 1_500 } }, { id: 13, change: { status: "active" } }]);
    // Unified `amount` field works identically to `limit` for budget_update.
    const byAmount = await changeDraftCoachTool.run({ action: "budget_update", fields: { budget_id: 12, amount: 1_500, title: "أكل" } }, ctx);
    expect(byAmount.response).toMatchObject({ ok: true });
    expect(byAmount.card).toMatchObject({ title: "تعديل حد الميزانية", items: [{ label: "أكل", amount: 1_500 }] });
  });
});
