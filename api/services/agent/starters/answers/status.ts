/** The answers about where the person stands: until payday, the month, a day, what is due. */
import { arabicDisplayName } from "../../../../lib/category-registry";
import { daysBetween } from "../../../coach/schedule";
import { grouped, repeatedCharge } from "../catalog";
import { factCard, type Row } from "../figures";
import { dayName, timesWord } from "../words";
import { type Answer, type Answering, cardLines, category, expectedIncome, lever, perDayOf, share, tooEarly, until } from "./shared";

/** Spending already passed the income: nothing about a daily amount makes sense. «لأ» answers only a yes-or-no question. */
function overspent(a: Answering, yesOrNo: boolean): Answer {
  const picture = a.ctx.picture!;
  const over = a.figures.say("الصرف فوق الدخل", picture.spent - picture.income);
  return {
    verdict: a.t(
      `${yesOrNo ? "لأ" : "مفيش مبلغ متاح"}: صرفت أكتر من دخلك الشهر ده بـ ${over}.`,
      `${yesOrNo ? "No" : "Nothing is free"}: you have already spent ${over} more than this month's income.`,
    ),
    rest: [
      a.t(
        `أي مصروف لحد ${until(a)} هيزوّد الفرق، فخلّيه على الضروري بس.`,
        `Anything you spend until ${until(a)} adds to that, so keep it to the essentials.`,
      ),
      expectedIncome(a),
    ],
  };
}

export function tillPayday(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const picture = ctx.picture!;
  const P = until(a);
  const perDay = picture.spendablePerDay!;
  const projected = picture.projectedLeft!;
  const free = picture.income - picture.spent;
  const blocks = factCard(ctx, "till_payday", picture.period.isSalaryCycle ? "لحد القبض" : "لآخر الشهر", [
    { label: "اتصرف", value: picture.spent },
    { label: "فاضل من الدخل", value: Math.round(Math.max(0, free)) },
    { label: picture.period.isSalaryCycle ? "مستحق قبل القبض" : "مستحق قبل آخر الشهر", value: picture.dueTillPayday },
    { label: "تقدر تصرف في اليوم", value: Math.round(perDay), unit: "EGP/day" },
  ]);
  if (free <= 0) return { ...overspent(a, true), blocks };
  const nearest = [...picture.dueItems].sort((x, y) => x.day.localeCompare(y.day))[0];
  if (picture.dueTillPayday > free && nearest) {
    const missing = f.say("الناقص عن الالتزامات", picture.dueTillPayday - free);
    const day = dayName(nearest.day, a.lang);
    return {
      verdict: t(`لأ: اللي فاضل من دخلك ناقص ${missing} عن اللي عليك.`, `No: what is left of your income is ${missing} short of what you owe.`),
      rest: [
        t(
          `يعني مفيش مبلغ حر لحد ${P}. ابدأ بـ«${nearest.title}» يوم ${day}، وشوف إيه من الباقي يتأجل.`,
          `So nothing is free to spend until ${P}. Start with “${nearest.title}” on ${day}, and see which of the rest can wait.`,
        ),
        expectedIncome(a),
      ],
      blocks,
    };
  }
  if (picture.early) {
    const daily = f.say("المتاح في اليوم", perDay, "EGP/day");
    return {
      verdict: tooEarly(a),
      rest: [t(`عشان تكمّل لحد ${P}، خلّيك في حدود ${daily}.`, `To make it to ${P}, stay around ${daily}.`), expectedIncome(a)],
      blocks,
    };
  }
  if (projected < 0) {
    const short = f.say("العجز المتوقع", -projected);
    const verdict = t(`بالمعدل ده لأ: هتقفل الشهر ناقص ${short}.`, `Not at this pace: the month would end ${short} short.`);
    if (perDay < 1) {
      return { verdict, rest: [t(`خلّي الصرف على الضروري بس لحد ${P}.`, `Keep to the essentials until ${P}.`), expectedIncome(a)], blocks };
    }
    const from = f.n("المصروف المتغير في اليوم", picture.variablePerDay, "EGP/day");
    const to = f.say("المتاح في اليوم", perDay, "EGP/day");
    const rest = [t(`عشان تكمّل، انزل من ${from} لـ ${to}.`, `To make it, come down from EGP ${from} to ${to}.`)];
    const top = lever(ctx);
    const gap = picture.variablePerDay - perDay;
    if (top && gap > 0) {
      const pace = perDayOf(ctx, top.amount);
      if (gap <= pace / 2) {
        const cut = f.say("التقليل في اليوم", gap, "EGP/day");
        rest.push(t(`أسهل مكان تبدأ بيه ${category(a, top.id)}: ${cut} أقل وهتكمّل.`, `The easiest place to start is ${category(a, top.id)}: ${cut} less gets you there.`));
      } else {
        const catPace = f.say(`${arabicDisplayName(top.id)} في اليوم`, pace, "EGP/day");
        rest.push(
          t(
            `ابدأ ب${category(a, top.id)} (${catPace})، بس لوحده مش كفاية: أجّل كمان أي حاجة تستنى لبعد ${P}.`,
            `Start with ${category(a, top.id)} (${catPace}), but it isn't enough on its own: leave anything that can wait until after ${P}.`,
          ),
        );
      }
    }
    return { verdict, rest: [...rest, expectedIncome(a)], blocks };
  }
  const left = f.say("المتوقع يفضل", projected);
  const daily = f.say("المتاح في اليوم", perDay, "EGP/day");
  if (projected < picture.income * 0.05) {
    return {
      verdict: t(`على الحافة: هيفضل معاك حوالي ${left} بس.`, `Just about: only ${left} would be left.`),
      rest: [
        t(`خلّيك في حدود ${daily} لحد ${P}، وأي حاجة كبيرة أجّلها لبعده.`, `Stay around ${daily} until ${P}, and leave anything big for after it.`),
        expectedIncome(a),
      ],
      blocks,
    };
  }
  const pace = f.say("المصروف المتغير في اليوم", picture.variablePerDay, "EGP/day");
  return {
    verdict: t(`أيوه، وهيفضل معاك حوالي ${left}.`, `Yes, with about ${left} to spare.`),
    rest: [t(`تقدر تصرف ${daily} لحد ${P}، ومعدلك دلوقتي ${pace}.`, `You can spend ${daily} until ${P}, and you are at ${pace} now.`), expectedIncome(a)],
    blocks,
  };
}

/** The one thing of the month that matters most after its state. */
function oneThing(a: Answering): string {
  const { ctx, figures: f, t } = a;
  const picture = ctx.picture!;
  const projected = picture.projectedLeft;
  if (projected !== null && projected < 0) {
    if (!picture.spendablePerDay) return t(`خلّي الصرف على الضروري بس لحد ${until(a)}.`, `Keep to the essentials until ${until(a)}.`);
    const daily = f.say("المتاح في اليوم", picture.spendablePerDay, "EGP/day");
    return t(`خلّي المتغير في حدود ${daily} لحد ${until(a)}.`, `Keep the variable part around ${daily} until ${until(a)}.`);
  }
  const charge = repeatedCharge(ctx);
  if (charge) {
    const amount = f.say("المبلغ المتكرر", charge.amount);
    const times = timesWord(charge.entries.length, a.lang);
    return t(`وراجع «${charge.label}»: متسجل ${times} بـ ${amount}.`, `Check “${charge.label}” too: it is recorded ${times} at ${amount}.`);
  }
  const [due] = picture.dueItems.filter((item) => daysBetween(ctx.today, item.day) <= 7).sort((x, y) => x.day.localeCompare(y.day));
  if (due) {
    const amount = f.say(due.title, due.amount);
    const day = dayName(due.day, a.lang);
    return t(`وعليك «${due.title}» ${amount} يوم ${day}.`, `“${due.title}” is due on ${day}: ${amount}.`);
  }
  if (projected === null) return t("سجّل مرتبك وأقولك الشهر هيقفل إزاي.", "Record your salary and I can tell you how the month will end.");
  const [top] = grouped(ctx.entries, (entry) => entry.category);
  const pct = f.say(`${arabicDisplayName(top.key)} من المصروف`, share(top.amount, picture.spent), "percent");
  return t(`أكبر بند ${category(a, top.key)}: ${pct} من صرفك.`, `The biggest part is ${category(a, top.key)}: ${pct} of your spending.`);
}

export function monthCheck(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const picture = ctx.picture!;
  const projected = picture.projectedLeft;
  let verdict: string;
  const total = projected === null;
  if (total) {
    const spent = f.say("مصروف الشهر لحد النهارده", picture.spent);
    verdict = t(`صرفت ${spent} لحد النهارده.`, `You have spent ${spent} so far.`);
  } else if (picture.early && picture.spent < picture.income) verdict = tooEarly(a);
  else if (projected < 0) {
    const short = f.say("العجز المتوقع", -projected);
    verdict = t(`محتاج وقفة: بالمعدل ده هتقفل الشهر ناقص ${short}.`, `This needs attention: at this pace the month ends ${short} short.`);
  } else {
    const left = f.say("المتوقع يفضل", projected);
    verdict =
      projected < picture.income * 0.1
        ? t(`على الحافة: بالمعدل ده هيفضل معاك حوالي ${left} بس.`, `On the edge: at this pace only about ${left} would be left.`)
        : t(`ماشي كويس: بالمعدل ده هيفضل معاك حوالي ${left}.`, `Going well: at this pace about ${left} will be left.`);
  }
  const fixed = f.say("المصروف الثابت", picture.fixed);
  const variable = f.say("المصروف المتغير", picture.variable);
  return {
    verdict,
    rest: [
      // The total is said once: in the first sentence, else on the card (a fifth figure would be one too many).
      total
        ? t(
            `منهم ${fixed} ثابت (فواتير واشتراكات وأقساط)، و${variable} متغير.`,
            `Of that, ${fixed} is fixed (bills, subscriptions, instalments) and ${variable} is variable.`,
          )
        : t(
            `مصروفك لحد دلوقتي: ${fixed} ثابت (فواتير واشتراكات وأقساط)، و${variable} متغير.`,
            `So far you have spent ${fixed} on fixed costs (bills, subscriptions, instalments) and ${variable} on the rest.`,
          ),
      oneThing(a),
      expectedIncome(a),
    ],
    blocks: factCard(ctx, "month_check", "وضعك الشهر ده", [
      { label: "اتصرف", value: picture.spent },
      { label: "ثابت", value: picture.fixed },
      { label: "متغير", value: picture.variable },
      ...(projected === null || (picture.early && picture.spent < picture.income) ? [] : [{ label: projected < 0 ? "العجز المتوقع" : "المتوقع يفضل", value: Math.round(Math.abs(projected)) }]),
    ]),
  };
}

export function perDay(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const picture = ctx.picture!;
  const amount = picture.spendablePerDay!;
  const P = until(a);
  const blocks = factCard(ctx, "per_day", picture.period.isSalaryCycle ? "المتاح لحد القبض" : "المتاح لآخر الشهر", [
    { label: "تقدر تصرف في اليوم", value: Math.round(amount), unit: "EGP/day" },
    { label: "المتغير في اليوم لحد دلوقتي", value: Math.round(picture.variablePerDay), unit: "EGP/day" },
    { label: "محجوز للمستحق", value: picture.dueTillPayday },
    { label: "فاضل من الدخل", value: Math.round(Math.max(0, picture.income - picture.spent)) },
  ]);
  if (amount < 1) {
    if (picture.spent >= picture.income || picture.dueTillPayday === 0) return { ...overspent(a, false), blocks };
    return {
      verdict: t(
        `مفيش مبلغ حر لحد ${P}: اللي فاضل من دخلك كله رايح للي عليك.`,
        `Nothing is free until ${P}: everything left of your income goes to what you owe.`,
      ),
      rest: [
        t("خلّي الصرف على الضروري بس، وشوف إيه من الالتزامات يتأجل.", "Keep to the essentials, and see which payments can wait."),
        expectedIncome(a),
      ],
      blocks,
    };
  }
  const daily = f.say("المتاح في اليوم", amount, "EGP/day");
  const rest: string[] = [];
  if (picture.variablePerDay > amount * 1.1) {
    const pace = f.n("المصروف المتغير في اليوم", picture.variablePerDay, "EGP/day");
    // Of the two figures as they are said, so that they add up on the screen.
    const diff = f.say("الفرق في اليوم", Math.round(picture.variablePerDay) - Math.round(amount), "EGP/day");
    rest.push(t(`معدلك دلوقتي ${pace}، يعني محتاج تنزل ${diff}.`, `You are at EGP ${pace} a day now, so that means ${diff} less.`));
  } else {
    const pace = f.say("المصروف المتغير في اليوم", picture.variablePerDay, "EGP/day");
    rest.push(t(`معدلك دلوقتي ${pace}، يعني ماشي في الأمان.`, `You are at ${pace} now, so you are on track.`));
  }
  if (picture.dueTillPayday > 0) {
    const due = f.say("المستحق", picture.dueTillPayday);
    rest.push(t(`وده بعد ما حجزت ${due} للي لسه عليك.`, `That already sets aside ${due} for what you still owe.`));
  }
  return { verdict: t(`حوالي ${daily} لحد ${P}.`, `About ${daily} until ${P}.`), rest: [...rest, expectedIncome(a)], blocks };
}

export function dueSoon(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const picture = ctx.picture!;
  const items = [...picture.dueItems].sort((x, y) => x.day.localeCompare(y.day));
  const [next] = items;
  const total = picture.dueTillPayday;
  const left = picture.incomeSource === "none" ? null : Math.max(0, picture.income - picture.spent);
  const P = until(a);
  const amount = f.say(next.title, next.amount);
  const day = dayName(next.day, a.lang);
  let missing = "";
  if (left !== null && left < total) missing = f.say("الناقص عن الالتزامات", total - left);

  let verdict: string;
  const rest: string[] = [];
  if (items.length === 1) {
    verdict = t(
      `عليك حاجة واحدة لحد ${P}: «${next.title}»، ${amount} يوم ${day}.`,
      `You have one payment before ${P}: “${next.title}”, ${amount} on ${day}.`,
    );
    if (left !== null) {
      rest.push(
        missing
          ? t(`اللي فاضل من دخلك ناقص ${missing}.`, `What is left of your income is ${missing} short of it.`)
          : t("اللي فاضل من دخلك يغطيها.", "What is left of your income covers it."),
      );
    }
  } else {
    const all = f.say("المستحق", total);
    if (left === null) verdict = t(`عليك ${all} لحد ${P}.`, `You owe ${all} before ${P}.`);
    else if (missing) {
      verdict = t(
        `عليك ${all} لحد ${P}، بس اللي فاضل من دخلك ناقص ${missing}.`,
        `You owe ${all} before ${P}, but what is left of your income is ${missing} short.`,
      );
    } else {
      verdict = t(
        `عليك ${all} لحد ${P}، واللي فاضل من دخلك يغطيهم.`,
        `You owe ${all} before ${P}, and what is left of your income covers it.`,
      );
    }
    rest.push(t(`أقرب حاجة «${next.title}»: ${amount} يوم ${day}.`, `Next is “${next.title}”: ${amount} on ${day}.`));
  }
  if (left !== null && !missing && !picture.early && (picture.projectedLeft ?? 0) < 0) {
    rest.push(
      t(
        "بس بمعدل صرفك دلوقتي الشهر هيقفل ناقص، فاحجز المبلغ ده على جنب من النهارده.",
        "At your current pace the month still ends short, so set this aside today.",
      ),
    );
  }

  const shown = items.length > 4 ? items.slice(0, 4) : items;
  const rows: Row[] = shown.map((item) => ({ label: `${item.title} · ${dayName(item.day, "ar")}`, value: item.amount }));
  if (items.length > shown.length) rows.push({ label: "باقي المستحقات", value: sumDue(items.slice(shown.length)) });
  rows.push({ label: "إجمالي المستحق", value: total });
  if (left !== null) rows.push({ label: "فاضل من الدخل", value: Math.round(left) });
  return {
    verdict,
    lines: cardLines(a, items.map((item) => ({ ar: item.title, en: item.title, value: item.amount }))),
    rest: [...rest, expectedIncome(a)],
    blocks: factCard(ctx, "due_soon", picture.period.isSalaryCycle ? "اللي عليك لحد القبض" : "اللي عليك لآخر الشهر", rows, ""),
  };
}

const sumDue = (items: Array<{ amount: number }>) => items.reduce((sum, item) => sum + item.amount, 0);
