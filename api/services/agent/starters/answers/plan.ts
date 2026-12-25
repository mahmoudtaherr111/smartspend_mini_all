/** The answers that plan: a goal, the salary, a saving, a budget. */
import { arabicDisplayName } from "../../../../lib/category-registry";
import { everyday, everydayOf, grouped, monthPace, savingTarget, totalOf } from "../catalog";
import { factCard, type Row } from "../figures";
import { CUTTABLE, englishCategory, theCategory } from "../words";
import { type Answer, type Answering, budgetLimit, budgetOffer, category, expectedIncome, lever, perDayOf, toStep, until } from "./shared";

export function goalPace(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const picture = ctx.picture!;
  // The newest goal still being saved for.
  const goal = picture.goals.find((item) => item.remaining > 0)!;
  const capacity = picture.monthlyCapacity;
  const months = (label: string, value: number) => f.say(label, value, "months");
  const rows: Row[] = [{ label: goal.title, value: goal.target }];
  if (goal.saved > 0) rows.push({ label: "متحوش", value: goal.saved }, { label: "فاضل", value: goal.remaining });
  if (capacity !== null && capacity > 0) rows.push({ label: "بيفضل في الشهر", value: Math.round(capacity), unit: "EGP/month" });

  if (capacity === null) {
    const three = f.say("المطلوب في الشهر على 3 سنين", goal.remaining / 36, "EGP/month");
    const five = f.say("المطلوب في الشهر على 5 سنين", goal.remaining / 60, "EGP/month");
    rows.push(
      { label: "في الشهر علشان 3 سنين", value: Math.round(goal.remaining / 36), unit: "EGP/month" },
      { label: "في الشهر علشان 5 سنين", value: Math.round(goal.remaining / 60), unit: "EGP/month" },
    );
    const early = picture.income > 0;
    return {
      verdict: early
        ? t("لسه بدري أعرف الشهر بيفضّل معاك كام.", "It is too early to tell what a month leaves you.")
        : t("محتاج أعرف دخلك عشان أحسبها.", "I need your income to work it out."),
      rest: [
        t(
          `للعلم، عشان توصل لـ«${goal.title}» في 3 سنين حوّش ${three}، وفي 5 سنين ${five}. ${early ? "كمّل تسجيل الشهر ده واسألني تاني." : "مرتبك كام في الشهر؟"}`,
          `For reference, reaching “${goal.title}” in 3 years takes ${three}, and in 5 years ${five}. ${early ? "Keep recording this month and ask me again." : "What is your monthly salary?"}`,
        ),
      ],
      blocks: factCard(ctx, "goal_pace", "هدفك", rows, ""),
    };
  }

  if (goal.months !== null && goal.months <= 120) {
    const time = months(`مدة هدف ${goal.title}`, goal.months);
    const leaves = f.say("اللي بيفضل في الشهر", capacity);
    const rest = [t(`الشهر بيفضّل معاك حوالي ${leaves}.`, `A month leaves you about ${leaves}.`)];
    const extra = toStep(capacity * 0.25, 50);
    if (extra > 0 && Math.ceil(goal.remaining / (capacity + extra)) < goal.months) {
      const more = f.say("الزيادة المقترحة", extra);
      const sooner = months(`مدة هدف ${goal.title} بالزيادة`, Math.ceil(goal.remaining / (capacity + extra)));
      rest.push(t(`لو زوّدتهم ${more}، توصل في ${sooner}.`, `Add ${more} and it takes ${sooner}.`));
    }
    rows.push({ label: "المدة بالشهور", value: goal.months, unit: "months" });
    return {
      verdict: t(`بالمعدل ده توصل لـ«${goal.title}» في ${time}.`, `At this pace you reach “${goal.title}” in ${time}.`),
      rest,
      blocks: factCard(ctx, "goal_pace", "هدفك", rows, ""),
    };
  }

  let verdict: string;
  if (capacity > 0) {
    const leaves = f.say("اللي بيفضل في الشهر", capacity);
    verdict = t(`بعيد شوية بالمعدل ده: الشهر بيفضّل معاك حوالي ${leaves} بس.`, `It is a way off at this pace: a month leaves only about ${leaves}.`);
  } else {
    verdict = t("بعيد شوية دلوقتي: الشهر مش بيفضّل حاجة تتحوش.", "It is a way off for now: the month leaves nothing to save.");
  }
  // A stage a year long: it can be reached, where a share of a far goal could still be ten years away.
  // Never more in the year than what remains.
  const monthly = Math.max(50, Math.min(toStep(picture.income * 0.1, 50), Math.ceil(goal.remaining / 12 / 50) * 50));
  const saved = f.say("التحويش في الشهر", monthly, "EGP/month");
  const first = f.say("اللي يتجمع في سنة", monthly * 12);
  rows.push({ label: "لو حوّشت في الشهر", value: monthly, unit: "EGP/month" }, { label: "بعد سنة", value: monthly * 12 });
  return {
    verdict,
    rest: [
      t(
        `ابدأ بمرحلة سنة: حوّش ${saved}، يبقى معاك ${first}، وساعتها نظبط الخطة على وضعك.`,
        `Start with a stage of one year: save ${saved} and you will have ${first}, and then we adjust the plan to where you are.`,
      ),
    ],
    blocks: factCard(ctx, "goal_pace", "هدفك", rows, ""),
  };
}

/** A salary the person names, with nothing recorded to stand on: half, a third or so, and what is left to save. */
function splitNamed(a: Answering, income: number): Answer {
  const { figures: f, t } = a;
  const needs = toStep(income * 0.5, 50);
  const saving = toStep(income * 0.15, 50);
  const living = income - needs - saving;
  const [needsText, livingText, savingText] = [f.say("الأساسيات", needs), f.say("المعيشة", living), f.say("الادخار", saving)];
  const daily = f.say("المعيشة في اليوم", living / 30, "EGP/day");
  return {
    verdict: t(
      `قسّمه تلاتة: ${needsText} للأساسيات (إيجار وفواتير وأقساط وأكل البيت)، ${livingText} لباقي المعيشة، و${savingText} تحوّشهم.`,
      `Split it in three: ${needsText} for the essentials (rent, bills, instalments, groceries), ${livingText} for the rest of living, and ${savingText} to save.`,
    ),
    rest: [
      t(
        `باقي المعيشة كده ${daily}. حوّل جزء التحويش أول ما المرتب ينزل، قبل ما تبدأ تصرف.`,
        `The rest of living comes to ${daily}. Move the savings part the day the salary arrives, before you start spending.`,
      ),
      t("اكتبلي إيجارك وفواتيرك الثابتة وأظبط القسمة عليك.", "Write me your rent and fixed bills and I will fit the split to you."),
    ],
    blocks: [
      {
        kind: "fact",
        id: "starter_split_salary",
        title: "تقسيم المرتب",
        items: [
          { label: "الأساسيات", value: needs, unit: "EGP" },
          { label: "باقي المعيشة", value: living, unit: "EGP" },
          { label: "ادخار", value: saving, unit: "EGP" },
          { label: "المعيشة في اليوم", value: Math.round(living / 30), unit: "EGP/day" },
        ],
      },
    ],
  };
}

export function splitSalary(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  // The salary they have is split on what they really pay; any other sum on its own.
  const named = a.match.amount;
  if (named && (!ctx.picture || Math.abs(ctx.picture.income - named) > named * 0.05)) return splitNamed(a, named);
  const picture = ctx.picture!;
  const fixed = picture.fixed + picture.dueTillPayday;
  const free = Math.max(0, picture.income - fixed);
  if (free <= 0) {
    const all = f.say("الثابت والمستحق", fixed);
    return {
      verdict: t(`الثابت واللي عليك (${all}) واخدين الدخل كله.`, `Fixed costs and what you owe (${all}) take the whole income.`),
      rest: [t("قبل أي تقسيم، شوف إيه فيهم يتقلل أو يتأجل.", "Before any split, see which of them can be cut or wait."), expectedIncome(a)],
    };
  }
  const saving = toStep(Math.min(picture.income * 0.15, free * 0.25), 50);
  const living = Math.round(free - saving);
  const day = living / picture.period.daysTotal;
  const livingText = f.say("المعيشة", living);
  const savingText = f.say("الادخار", saving);
  let verdict: string;
  if (fixed > 0) {
    const fixedText = f.say("الثابت والمستحق", fixed);
    verdict = t(
      `قسّمه تلاتة: ${fixedText} للثابت واللي عليك، ${livingText} للمعيشة، و${savingText} تحوّشهم.`,
      `Split it in three: ${fixedText} for fixed costs and what you owe, ${livingText} for living, and ${savingText} to save.`,
    );
  } else verdict = t(`قسّمه: ${livingText} للمعيشة، و${savingText} تحوّشهم.`, `Split it: ${livingText} for living, and ${savingText} to save.`);
  const daily = f.say("المعيشة في اليوم", day, "EGP/day");
  return {
    verdict,
    rest: [
      t(
        `المعيشة كده ${daily}. حوّل جزء التحويش أول ما المرتب ينزل، قبل ما تبدأ تصرف.`,
        `Living comes to ${daily}. Move the savings part the day the salary arrives, before you start spending.`,
      ),
      fixed < picture.income * 0.05
        ? t("لو عليك إيجار أو فواتير مش متسجلة، قولي عليها وأظبط القسمة.", "If you have rent or bills that aren't recorded, tell me and I will adjust the split.")
        : "",
      expectedIncome(a),
    ],
    blocks: factCard(ctx, "split_salary", "تقسيم المرتب", [
      { label: "ثابت ومستحق", value: Math.round(fixed) },
      { label: "معيشة", value: living },
      { label: "ادخار", value: saving },
      { label: "المعيشة في اليوم", value: Math.round(day), unit: "EGP/day" },
    ], ""),
  };
}

export function saveAmount(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const picture = ctx.picture!;
  const target = a.match.amount ?? savingTarget(ctx)!;
  const days = picture.period.daysTotal;
  const top = grouped(everyday(ctx), (entry) => entry.category)
    .filter((group) => CUTTABLE[group.key])
    .slice(0, 2)
    .map((group) => ({ id: group.key, amount: group.amount, month: monthPace(ctx, group.amount) }));
  const [first] = top;
  // One category when a fifth of it is enough, else the two biggest, each in proportion.
  const used = first.month * 0.2 >= target ? top.slice(0, 1) : top;
  const all = used.reduce((sum, item) => sum + item.month, 0);
  const short = !picture.early && picture.projectedLeft !== null && picture.projectedLeft < 0 ? -picture.projectedLeft : 0;
  const big = !short && target > all * 0.4;
  const part = big ? toStep(all * 0.2, 50) || 50 : target;
  const the = category(a, first.id);
  const rows: Row[] = [
    { label: "هدف التوفير", value: target, unit: "EGP/month" },
    { label: "يعني في اليوم", value: Math.round(target / days), unit: "EGP/day" },
    ...used.map((item): Row => ({ label: `${arabicDisplayName(item.id)} دلوقتي`, value: Math.round(item.month), unit: "EGP/month" })),
  ];
  const blocks = factCard(ctx, "save_amount", "خطة التوفير", rows);
  // The budget offered takes the category's own part of the saving off its month.
  const offer = () => {
    if (ctx.budgetCategories.includes(first.id)) return budgetOffer(a, first.id, first.amount);
    const own = used.length > 1 && !big ? first.month / all : 1;
    const limit = Math.max(50, toStep(first.month - Math.min(part * own, first.month / 2), 50));
    const label = `حد ميزانية ${arabicDisplayName(first.id)}`;
    if (a.lang === "en") return `Want me to set a budget of ${f.say(label, limit, "EGP/month")} for ${the}?`;
    return `أعملك ميزانية ${CUTTABLE[first.id].for} بـ ${f.n(label, limit, "EGP/month")} جنيه في الشهر؟`;
  };

  if (short) {
    const missing = f.say("العجز المتوقع", short);
    const need = short / Math.max(1, picture.period.daysLeft);
    const most = perDayOf(ctx, first.amount) / 2;
    const cut = f.say("التقليل في اليوم", Math.min(need, most), "EGP/day");
    const P = until(a);
    return {
      verdict: t(`الأول نقفل العجز: بالمعدل ده الشهر ناقص ${missing}.`, `First close the gap: at this pace the month is ${missing} short.`),
      rest: [
        need <= most
          ? t(`قلل ${the} ${cut} لحد ${P}، ومن أول الشهر الجاي يبدأ التوفير.`, `Cut ${the} by ${cut} until ${P}, and saving starts next month.`)
          : t(
              `قلل ${the} ${cut} لحد ${P}، وأجّل أي حاجة تستنى، ومن أول الشهر الجاي يبدأ التوفير.`,
              `Cut ${the} by ${cut} until ${P}, leave anything that can wait, and saving starts next month.`,
            ),
        offer(),
      ],
      blocks,
    };
  }
  if (big) {
    const half = f.say("ابدأ بالمبلغ ده", part);
    const day = f.say("التوفير في اليوم", part / days, "EGP/day");
    return {
      verdict: t(`كبيرة شوية على مصروفك دلوقتي: ابدأ بـ ${half} في الشهر.`, `That is a lot for your spending now: start with ${half} a month.`),
      rest: [t(`يعني ${day} أقل، وأسهل مكان تبدأ بيه ${the}.`, `That is ${day} less, and the easiest place to start is ${the}.`), offer()],
      blocks,
    };
  }
  const goal = f.n("هدف التوفير", target, "EGP/month");
  if (used.length === 1) {
    const day = f.say("التوفير في اليوم", target / days, "EGP/day");
    return {
      verdict: t(`ينفع: ${goal} جنيه في الشهر يعني ${day} أقل.`, `Doable: EGP ${goal} a month means ${day} less.`),
      rest: [t(`أسهل مكان تبدأ بيه ${the}.`, `The easiest place to start is ${the}.`), offer()],
      blocks,
    };
  }
  const second = category(a, used[1].id);
  const [one, two] = used.map((item) => f.say(`التقليل من ${arabicDisplayName(item.id)}`, (target * (item.month / all)) / days, "EGP/day"));
  return {
    verdict: t(`ينفع: ${goal} جنيه في الشهر.`, `Doable: EGP ${goal} a month.`),
    rest: [t(`خد ${one} من ${the}، و${two} من ${second}.`, `Take ${one} from ${the} and ${two} from ${second}.`), offer()],
    blocks,
  };
}

export async function categoryBudget(a: Answering): Promise<Answer | null> {
  const { ctx, figures: f, t } = a;
  const id = a.match.category ?? lever(ctx)!.id;
  const name = arabicDisplayName(id);
  const amount = totalOf(ctx.entries.filter((entry) => entry.category === id));
  const usual = everydayOf(ctx, id) || amount;
  const limit = budgetLimit(ctx, usual, 0.9);
  // The limit is in the ledger before the draft is asked for, which takes no figure nothing backs.
  const limitText = f.n(`حد ميزانية ${name}`, limit, "EGP/month");
  const pace = f.say(`${name} في الشهر`, monthPace(ctx, usual), "EGP/month");
  const spent = f.say(name, amount);
  const { response, block } = await a.runTool("change_draft", { action: "budget_create", fields: { category: name, limit } });
  if (!response.ok) return null;
  return {
    verdict: t(
      `ميزانية ${theCategory(id)}: ${limitText} جنيه في الشهر.`,
      `${f.say(`حد ميزانية ${name}`, limit, "EGP/month")} for ${englishCategory(id)}.`,
    ),
    rest: [
      t(
        `معدلك ماشي على ${pace}، فده أقل بالعُشر تقريباً. صرفت منها ${spent} لحد دلوقتي. أأكدها؟`,
        `You are heading for ${pace}, so this is about a tenth less. You have used ${spent} of it so far. Shall I confirm it?`,
      ),
    ],
    blocks: block ? [block] : [],
  };
}
