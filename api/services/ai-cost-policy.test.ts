import {
  buildDeterministicFallbackEmbedding,
  evaluateRetrievalQuality,
  fallbackVectorSearch,
  resolveAICostPolicy,
  resolveAIRollout,
  sanitizeReportTextAgainstFacts,
  summarizeAICostMetrics,
  validateNumbersAgainstFacts,
} from "./ai-cost-policy";
import type { ResolvedFact } from "./ai-kernel/types";

describe("AI cost policy", () => {
  it("keeps one tool round by default and allows two only for complex chat intents", () => {
    expect(
      resolveAICostPolicy({
        channel: "chat",
        plan: "free",
        intentKind: "finance_query",
      }).maxToolRounds,
    ).toBe(1);

    expect(
      resolveAICostPolicy({
        channel: "chat",
        plan: "free",
        intentKind: "goal_planning",
      }).maxToolRounds,
    ).toBe(2);

    expect(
      resolveAICostPolicy({
        channel: "voice",
        plan: "ultra",
        intentKind: "finance_analysis",
      }).maxToolRounds,
    ).toBe(1);
  });

  it("clamps admin token overrides to hard channel caps", () => {
    const policy = resolveAICostPolicy({
      channel: "chat",
      plan: "free",
      intentKind: "finance_query",
      settings: {
        ai_cost_chat_max_output_free: "99999",
      },
    });

    expect(policy.maxOutputTokens).toBe(1200);
  });

  it("supports admin-only, allow-list, plan, and percentage rollout gates", () => {
    expect(
      resolveAIRollout({
        userId: 1,
        role: "user",
        plan: "free",
        settings: { ai_kernel_rollout_admin_only: "true" },
      }),
    ).toMatchObject({ enabled: false, reason: "admin_only" });

    expect(
      resolveAIRollout({
        userId: 1,
        role: "admin",
        plan: "free",
        settings: { ai_kernel_rollout_admin_only: "true" },
      }),
    ).toMatchObject({ enabled: true, reason: "admin" });

    expect(
      resolveAIRollout({
        userId: 99,
        role: "user",
        plan: "free",
        settings: {
          ai_kernel_rollout_percentage: "0",
          ai_kernel_rollout_user_ids: "99",
        },
      }),
    ).toMatchObject({ enabled: true, reason: "user_allowlist" });

    expect(
      resolveAIRollout({
        userId: 2,
        role: "user",
        plan: "free",
        settings: { ai_kernel_rollout_plans: "pro,ultra" },
      }),
    ).toMatchObject({ enabled: false, reason: "plan_not_in_rollout" });
  });

  it("flags response numbers that are not backed by facts", () => {
    const facts: ResolvedFact[] = [
      {
        id: "total",
        dataNeedId: "summary",
        label: "total_expense",
        value: 1200,
        source: "finance.summary",
        confidence: 1,
      },
      {
        id: "food",
        dataNeedId: "category",
        label: "food",
        value: "food: ٣٠٠",
        source: "finance.category_total",
        confidence: 1,
      },
    ];

    const result = validateNumbersAgainstFacts(
      "إجمالي صرفك ١٢٠٠ جنيه، منهم 300 أكل و50 مواصلات.",
      facts,
    );

    expect(result.supported).toEqual(["1200", "300"]);
    expect(result.missing).toEqual(["50"]);
    expect(result.accuracy).toBeCloseTo(2 / 3);
  });

  it("scores retrieval quality from fact confidence and expected sources", () => {
    const quality = evaluateRetrievalQuality({
      query: "ازاي اربط SMS؟",
      facts: [
        {
          id: "guide",
          dataNeedId: "site",
          label: "site_guide",
          value: "SMS linking guide",
          source: "site_guide.search",
          confidence: 0.9,
        },
      ],
      expectedSources: ["site_guide.search"],
    });

    expect(quality).toMatchObject({
      resultCount: 1,
      expectedSourceHit: true,
    });
    expect(quality.score).toBeGreaterThan(0.9);
  });

  it("summarizes cost logs into channel averages", () => {
    const summary = summarizeAICostMetrics([
      { channel: "chat", totalTokens: 100, latencyMs: 400, costUnits: 150 },
      { channel: "chat", totalTokens: 300, latencyMs: 600, costUnits: 450 },
      { channel: "voice", totalTokens: 50, latencyMs: 1000, costUnits: 70 },
    ]);

    expect(summary.count).toBe(3);
    expect(summary.byChannel.chat).toMatchObject({
      count: 2,
      avgCostUnits: 300,
      avgTokens: 200,
      avgLatencyMs: 500,
    });
  });

  it("provides deterministic local fallback embeddings and lexical fallback search", () => {
    const a = buildDeterministicFallbackEmbedding("هدف عربية 100000", 256);
    const b = buildDeterministicFallbackEmbedding("هدف عربية 100000", 256);

    expect(a).toHaveLength(256);
    expect(a).toEqual(b);

    const results = fallbackVectorSearch({
      query: "هدف عربية",
      documents: [
        { id: "1", text: "خطة هدف عربية" },
        { id: "2", text: "شرح ربط SMS البنك" },
      ],
    });

    expect(results[0]).toMatchObject({ id: "1" });
  });

  it("keeps true report sentences with list numbers, counts, and server-provided percentages while dropping only unsupported sentences", () => {
    const facts: ResolvedFact[] = [
      { id: "f1", dataNeedId: "monthly_report", label: "total_income", value: 15000, source: "finance.summary", confidence: 1 },
      { id: "f2", dataNeedId: "monthly_report", label: "total_expense", value: 3000, source: "finance.summary", confidence: 1 },
      { id: "f3", dataNeedId: "monthly_report", label: "income_spent_percent", value: "20%", source: "finance.summary", confidence: 1 },
      { id: "f4", dataNeedId: "monthly_report", label: "savings_rate_percent", value: "80%", source: "finance.summary", confidence: 1 },
    ];

    const validReport =
      "1. دخلك 15,000 ج.م وصرفت 3,000 ج.م، يعني 20% من دخلك ووفرت 80%.\n2. دي 3 نصائح عملية للشهر الجاي: حافظ على نفس المعدل.";
    const clean = sanitizeReportTextAgainstFacts(validReport, facts);
    expect(clean.replaced).toBe(false);
    expect(clean.droppedSentences).toBe(0);
    expect(clean.text).toContain("15,000");
    expect(clean.text).toContain("20%");
    expect(clean.text).toContain("3 نصائح");

    const mixedReport =
      "إجمالي مصاريفك 3,000 ج.م من دخلك 15,000 ج.م. صرفت 9,500 ج.م على السفر الشهر ده. استمر في التوفير.";
    const partial = sanitizeReportTextAgainstFacts(mixedReport, facts);
    expect(partial.replaced).toBe(false);
    expect(partial.droppedSentences).toBe(1);
    expect(partial.text).toContain("3,000");
    expect(partial.text).not.toContain("9,500");
    expect(partial.text).toContain("استمر في التوفير");

    const allInvented = "صرفت 9,500 ج.م على الأكل ودفعت 4,200 ج.م فواتير.";
    const replaced = sanitizeReportTextAgainstFacts(allInvented, facts);
    expect(replaced.replaced).toBe(true);
    expect(replaced.droppedSentences).toBe(1);

    const magnitudeInvented = "صرفت 5 آلاف جنيه على الأكل الشهر ده. استمر في التوفير والمحافظة على ميزانيتك.";
    const magResult = sanitizeReportTextAgainstFacts(magnitudeInvented, facts);
    expect(magResult.droppedSentences).toBe(1);
    expect(magResult.text).not.toContain("5 آلاف");
    expect(magResult.text).toContain("استمر في التوفير");

    const enMagnitude = "You spent 5 thousand on travel this month. Keep saving consistently.";
    const enMagResult = sanitizeReportTextAgainstFacts(enMagnitude, facts);
    expect(enMagResult.droppedSentences).toBe(1);
    expect(enMagResult.text).not.toContain("5 thousand");
    expect(enMagResult.text).toContain("Keep saving");
  });

  it("does not take a figure at the start of a line for a list number", () => {
    const facts = { totalExpense: 3_000 };
    for (const invented of ["15.5% من دخلك راح على القهوة.", "12.400 جنيه صرفتها على السفر."]) {
      expect(sanitizeReportTextAgainstFacts(invented, facts).droppedSentences).toBe(1);
    }
    expect(sanitizeReportTextAgainstFacts("15. راجع اشتراكاتك.\n16.راجع فواتيرك.", facts).droppedSentences).toBe(0);
  });

  it("does not call headings alone a report, and drops a heading left with nothing under it", () => {
    const facts = { totalExpense: 3_000 };
    const headings = "تقرير ديسمبر المالي\n\nالقسم 1 - نظرة عامة\nبتصرف 750 جنيه كل أسبوع.\n\nالقسم 2 - تحليل الفئات\nالمطاعم وصلت 1,900 جنيه.\n\nالقسم 3 - التوصيات\nوفّر 450 جنيه في الشهر.";
    expect(sanitizeReportTextAgainstFacts(headings, facts).replaced).toBe(true);

    const partly = "القسم 1 - نظرة عامة\nصرفت 3,000 جنيه الشهر ده، وده إجمالي كل اللي سجلته.\n\nالقسم 2 - تحليل الفئات\nالمطاعم وصلت 1,900 جنيه.\n\nالقسم 3 - التوصيات\nراجع اشتراكاتك قبل ميعاد تجديدها.";
    const kept = sanitizeReportTextAgainstFacts(partly, facts);
    expect(kept.replaced).toBe(false);
    expect(kept.text).toBe("القسم 1 - نظرة عامة\nصرفت 3,000 جنيه الشهر ده، وده إجمالي كل اللي سجلته.\n\nالقسم 3 - التوصيات\nراجع اشتراكاتك قبل ميعاد تجديدها.");
  });
});
