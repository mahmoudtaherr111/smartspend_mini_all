import { describe, expect, it, vi } from "vitest";
import { translateBlock } from "../../../lib/messages/translate";
import { FactLedger } from "../../voice/brain/facts";
import type { ToolContext } from "../../voice/brain/tools/types";
import { writtenNumbers } from "../guard";
import { STARTERS } from "./catalog";
import { answerCases, context, entry, fakeTools, rich, type Case } from "./test-kit";
import { prepareStarter, type RunTool } from "./prepare";

async function answer(item: Case, lang: "ar" | "en", tools: RunTool = fakeTools(item.missing)) {
  const ledger = new FactLedger();
  const tool = { ledger, channel: item.channel ?? "chat" } as unknown as ToolContext;
  const prepared = await prepareStarter({ ...item.match, lang }, item.ctx, lang, tool, tools);
  return { prepared, ledger };
}

const cases = answerCases();
const named = (name: string) => cases.find((item) => item.name === name)!;
const say = async (name: string, lang: "ar" | "en" = "ar") => (await answer(named(name), lang)).prepared!.text;

/** Amounts and shares said in the sentences; rows and the note about an expected salary are not part of them. */
function figures(text: string): string[] {
  const sentences = text
    .split("\n")
    .filter((line) => !/^(•|\d\.)/.test(line))
    .join(" ")
    .replace(/حسبتها على مرتبك المتوقع[^.]*\.|This uses your expected salary[^.]*\./g, "")
    .replace(/[«“][^»”]*[»”]/g, "");
  return sentences.match(/EGP [\d,.]*\d|[\d,.]*\d جنيه|[\d.]+%/g) ?? [];
}

describe("an answer written by code", () => {
  it("covers every suggestion", () => {
    expect([...new Set(cases.map((item) => item.match.id))].sort()).toEqual(STARTERS.map((item) => item.id).sort());
  });

  it.each(cases)("$name", async (item) => {
    for (const lang of ["ar", "en"] as const) {
      const { prepared, ledger } = await answer(item, lang);
      expect(prepared, lang).not.toBeNull();
      const { text, blocks } = prepared!;
      expect(text).not.toMatch(/[{}]|undefined|NaN|null|\[object|Infinity|!|للأسف| {2}|(?<![\d-])-\d/);
      expect(figures(text).length, text).toBeLessThanOrEqual(4);
      // Every amount said is one the ledger holds.
      for (const figure of figures(text)) {
        const [{ value }] = writtenNumbers(figure);
        expect(
          ledger.all().some((fact) => Math.abs(fact.value - value) < 1),
          `${figure} in ${text}`,
        ).toBe(true);
      }
      expect(blocks.length).toBeLessThanOrEqual(1);
      if (blocks[0]?.kind === "fact") expect(blocks[0].items.length).toBeLessThanOrEqual(6);
    }
  });

  it("says whether they will make it, and what to do about it", async () => {
    expect(await say("till_payday: yes")).toMatch(/^أيوه، وهيفضل معاك حوالي [\d,]+ جنيه\.\n\n/);
    expect(await say("till_payday: no, one cut is enough")).toContain("أسهل مكان تبدأ بيه الأكل والشرب");
    expect(await say("till_payday: no, one cut is not enough")).toContain("ابدأ بالأكل والشرب (280 جنيه في اليوم)");
    expect(await say("till_payday: no, what is due is not covered")).toContain("ناقص 175 جنيه عن اللي عليك");
    expect(await say("till_payday: no, spent over the income", "en")).toContain("No: you have already spent EGP 1,275 more");
    expect(await say("till_payday: expected income")).toContain("حسبتها على مرتبك المتوقع");
  });

  it("waits for the salary, counts a big purchase once, and does not judge a month by its first days", async () => {
    expect(await say("till_payday: the salary is not in yet")).toContain("لأن المرتب لسه مش متسجل");
    // 9,100 spent, 65 a day of it a habit: 12,000 less 9,100 less 14 days of 65.
    expect(await say("till_payday: one big purchase")).toMatch(/^أيوه، وهيفضل معاك حوالي 1,99\d جنيه/);
    expect(await say("till_payday: the first days")).toMatch(/^لسه بدري نحكم الشهر هيقفل إزاي: فات منه 4 أيام بس/);
    expect(await say("month_check: the first days", "en")).toMatch(/^It's too early to say how the month will end: only 4 days in/);
  });

  it("calls a typed and a bank entry a likely double, never a double charge", async () => {
    expect(await say("repeated_charge: typed and from the bank")).toContain("غالباً دفعة واحدة اتسجلت مرتين");
    expect(await say("repeated_charge: the same day, both typed")).toContain("متسجل مرتين بـ 700 جنيه: الاتنين يوم 16 ديسمبر");
    expect(await say("repeated_charge: three days")).toContain("3 مرات");
    // The likely double is left out of the year: 1,510 less 700, twelve times.
    expect(await say("subscriptions: one recorded twice", "en")).toContain("EGP 9,720 a year");
  });

  it("gives a far goal a first stage, not hundreds of months", async () => {
    expect(await say("goal_pace: far")).toContain("ابدأ بمرحلة سنة: حوّش 2,000 جنيه في الشهر، يبقى معاك 24,000 جنيه");
    expect(await say("goal_pace: no income")).toContain("مرتبك كام في الشهر؟");
  });

  it("answers about the amount and the category that were named", async () => {
    expect(await say("save_amount: two categories")).toMatch(/^ينفع: 2,000 جنيه في الشهر\./);
    expect(await say("cut_category: transport")).toContain("صرفت على المواصلات 1,200 جنيه في 3 مرات");
  });

  it("drafts the budget it names, and gives way to the model when it cannot", async () => {
    const tools = vi.fn(fakeTools());
    const { prepared } = await answer(named("category_budget: drafted"), "ar", tools);
    // 4,765 over 17 days is 8,689 a month; a tenth under it, to the nearest fifty.
    expect(tools).toHaveBeenCalledWith("change_draft", { action: "budget_create", fields: { category: "أكل وشرب", limit: 7800 } });
    expect(prepared!.blocks[0]?.kind).toBe("draft");
    const refused: RunTool = async () => ({ response: { ok: false }, block: null });
    for (const name of ["category_budget: drafted", "gold_dollar: both", "bank_messages: app"]) {
      expect((await answer(named(name), "ar", refused)).prepared, name).toBeNull();
    }
    const failing: RunTool = async () => Promise.reject(new Error("down"));
    expect((await answer(named("gold_dollar: both"), "ar", failing)).prepared).toBeNull();
  });

  it("shows its card in English with nothing of ours left in Arabic", async () => {
    // What the person wrote stays as they wrote it.
    const theirs = /فاتورة المية|عربية|اشتراك كلاود|لحمة|فراخ|كارفور|مطعم|أوبر|هدوم|كهربا|محل النور|حاجة تانية/g;
    for (const item of cases) {
      for (const block of (await answer(item, "en")).prepared!.blocks) {
        if (block.kind === "guide" || block.kind === "draft") continue;
        expect(JSON.stringify(translateBlock(block, "en")).replace(theirs, ""), item.name).not.toMatch(/[\u0600-\u06FF]/);
      }
    }
  });

  it("is null when the question cannot be answered", async () => {
    const none = async (ctx: Case["ctx"], match: Case["match"]) => (await answer({ name: "", ctx, match }, "ar")).prepared;
    expect(await none(context({ entries: [] }), { id: "till_payday" })).toBeNull();
    expect(await none(rich(), { id: "cut_category", category: "shopping" })).toBeNull();
    expect(await none(context({ entries: [entry("food", 5)] }), { id: "cut_category", category: "food" })).toBeNull();
  });
});
