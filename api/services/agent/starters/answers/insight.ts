/** The answers about what their records show: where it goes, a category, a repeated charge, last month, subscriptions. */
import { arabicDisplayName } from "../../../../lib/category-registry";
import { daysBetween } from "../../../coach/schedule";
import { isFixedCategory } from "../../../finance-semantic-layer/money-picture";
import { everydayOf, grouped, monthPace, repeatedCharge, totalOf, subscriptionEntries } from "../catalog";
import { barCard, factCard, type Row } from "../figures";
import { CUTTABLE, dayName, englishCategory, theCategory, timesWord } from "../words";
import { type Answer, type Answering, budgetOffer, capital, cardLines, category, lever, perDayOf, share, toStep } from "./shared";

export function whereMoney(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const groups = grouped(ctx.entries, (entry) => entry.category);
  const all = totalOf(ctx.entries);
  const two = groups.slice(0, 2);
  const [first, second] = two;
  const pct = (group: (typeof two)[number]) => f.say(`${arabicDisplayName(group.key)} من المصروف`, share(group.amount, all), "percent");
  const pair = t(
    `${category(a, first.key)} (${pct(first)}) و${category(a, second.key)} (${pct(second)})`,
    `${category(a, first.key)} (${pct(first)}) and ${category(a, second.key)} (${pct(second)})`,
  );
  const verdict =
    first.amount + second.amount < all / 2
      ? t(`أكبر حاجتين: ${pair}.`, `The two biggest are ${pair}.`)
      : t(`أغلبها في حاجتين: ${pair}.`, `Most of it goes to two things: ${pair}.`);

  const top = lever(ctx);
  const fixed = two.filter((group) => isFixedCategory(arabicDisplayName(group.key)));
  const rest: string[] = [];
  if (!top) {
    rest.push(
      fixed.length
        ? t(
            "دي مصاريف ثابتة في الأغلب، فالتوفير فيها بمراجعة الفواتير والاشتراكات نفسها.",
            "These are mostly fixed, so saving means reviewing the bills and subscriptions themselves.",
          )
        : t("راجع العمليات الكبيرة فيهم، وشوف إيه كان ممكن يتأجل.", "Look over the large entries there and see what could have waited."),
    );
  } else {
    const pace = f.say(`${arabicDisplayName(top.id)} في اليوم`, perDayOf(ctx, top.amount), "EGP/day");
    const name = category(a, top.id);
    if (two.every((group) => CUTTABLE[group.key])) {
      rest.push(t(`الاتنين في إيدك، وأولهم ${name}: ${pace}.`, `Both are in your hands, starting with ${name}: ${pace}.`));
    } else if (fixed.length === 1) {
      const still = category(a, fixed[0].key);
      rest.push(
        t(
          `${still} مصروف ثابت كل شهر، واللي في إيدك ${name}: ${pace}.`,
          `Spending on ${still} is the same every month; the part you control is ${name}: ${pace}.`,
        ),
      );
    } else {
      rest.push(t(`اللي في إيدك ${name}: ${pace}.`, `The part you control is ${name}: ${pace}.`));
    }
    const saving = f.say("التوفير في الشهر", toStep(monthPace(ctx, top.amount) * 0.2, 50), "EGP/month");
    rest.push(t(`تقليل الخُمس يوفر لك حوالي ${saving}.`, `A fifth less saves you about ${saving}.`));
  }
  return {
    verdict,
    lines: cardLines(a, groups.map((group) => ({ ar: arabicDisplayName(group.key), en: capital(englishCategory(group.key)), value: group.amount }))),
    rest,
    blocks: barCard(ctx, "فلوسك رايحة فين", groups.map((group) => ({ label: arabicDisplayName(group.key), value: group.amount }))),
  };
}

export function cutCategory(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const id = a.match.category ?? lever(ctx)!.id;
  const name = arabicDisplayName(id);
  const mine = ctx.entries.filter((entry) => entry.category === id);
  const amount = totalOf(mine);
  const usual = everydayOf(ctx, id) || amount;
  const places = grouped(mine, (entry) => entry.label);
  const [place] = places;
  // One place among several that is small, or an entry with no words of its own, says nothing.
  const worthNaming = places.length >= 2 && place.key !== name && (place.count >= 2 || place.amount >= amount * 0.25);
  const spent = f.say(name, amount);
  const times = timesWord(mine.length, a.lang);
  f.n(`عدد مرات ${name}`, mine.length, "count");
  const rest: string[] = [];
  let verdict: string;
  if (worthNaming) {
    verdict = t(`صرفت على ${theCategory(id)} ${spent} في ${times}.`, `You spent ${spent} on ${englishCategory(id)} over ${times}.`);
    const most = f.say(place.key, place.amount);
    rest.push(t(`أكتر حاجة «${place.key}»: ${most}.`, `The biggest was “${place.key}”: ${most}.`));
  } else {
    const avg = f.say(`متوسط ${name}`, amount / mine.length);
    verdict = t(
      `صرفت على ${theCategory(id)} ${spent} في ${times}، بمتوسط ${avg}.`,
      `You spent ${spent} on ${englishCategory(id)} over ${times}, about ${avg} each.`,
    );
  }
  const saving = f.say("التوفير في الشهر", toStep(monthPace(ctx, usual) * 0.2, 50), "EGP/month");
  rest.push(t(`لو استغنيت عن مرة من كل خمسة، توفر حوالي ${saving}.`, `Skipping one time in five saves about ${saving}.`));
  rest.push(budgetOffer(a, id, usual));
  return {
    verdict,
    rest,
    blocks: places.length >= 2 ? barCard(ctx, `${name} راح في إيه`, places.map((item) => ({ label: item.key, value: item.amount }))) : [],
  };
}

export function repeated(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const charge = repeatedCharge(ctx)!;
  const { entries } = charge;
  // One typed and one from the bank's message within two days: most likely the same payment arriving twice.
  const typed = entries.find((entry) => !entry.fromBank);
  const likely =
    entries.length === 2 && typed !== undefined && entries.some((entry) => entry.fromBank && Math.abs(daysBetween(typed.day, entry.day)) <= 2);
  const amount = f.say("المبلغ المتكرر", charge.amount);
  const rows: Row[] = entries.slice(0, 5).map((entry) => ({
    label: `${entry.label} · ${dayName(entry.day, "ar")} · ${entry.fromBank ? "من رسالة البنك" : "تسجيل يدوي"}`,
    value: entry.amount,
  }));
  rows.push({ label: "مجموعهم", value: totalOf(entries) });
  const blocks = factCard(ctx, "repeated_charge", "العمليات المتكررة", rows);
  if (likely) {
    const day = dayName(typed.day, a.lang);
    const drop = f.say("اللي هينزل من المصروف", charge.amount);
    return {
      verdict: t(
        "غالباً دفعة واحدة اتسجلت مرتين: مرة بإيدك، ومرة من رسالة البنك.",
        "Most likely one payment recorded twice: once by you, and once from the bank message.",
      ),
      rest: [
        t(
          `المبلغ ${amount} يوم ${day}. لو هي فعلاً دفعة واحدة، افتح اللي سجلتها بإيدك وامسحها، ومصروف الشهر هينزل ${drop}.`,
          `It is ${amount} on ${day}. If it was one payment, open the entry you typed and delete it, and this month's spending drops by ${drop}.`,
        ),
      ],
      blocks,
    };
  }
  const days = [...new Set(entries.map((entry) => entry.day))].map((day) => dayName(day, a.lang));
  const times = timesWord(entries.length, a.lang);
  const when =
    days.length === 1
      ? t(`${entries.length === 2 ? "الاتنين" : "كلهم"} يوم ${days[0]}`, `${entries.length === 2 ? "both" : "all"} on ${days[0]}`)
      : `${days.slice(0, -1).join(t("، ", ", "))}${t(" و", " and ")}${days[days.length - 1]}`;
  return {
    verdict: t(`متسجل ${times} بـ ${amount}: ${when}.`, `It is recorded ${times} at ${amount}: ${when}.`),
    rest: [
      entries.length === 2
        ? t(
            "ممكن يكونوا دفعتين فعلاً، وممكن واحدة اتكررت: راجع كشف البنك، ولو فيه واحدة زيادة افتحها وامسحها.",
            "They may be two real payments, or one repeated: check the bank statement, and if one is extra, open it and delete it.",
          )
        : t(
            "ممكن كلهم دفعات فعلاً، وممكن فيه حاجة اتكررت: راجع كشف البنك، واللي تلاقيها زيادة افتحها وامسحها.",
            "They may all be real payments, or some may be repeated: check the bank statement, and open and delete any extra one.",
          ),
    ],
    blocks,
  };
}

export function compare(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const picture = ctx.picture!;
  const now = totalOf(ctx.entries);
  const before = totalOf(ctx.before);
  const gap = now - before;
  const same = Math.abs(gap) <= before * 0.03;
  const more = gap > 0;
  const then = new Map(grouped(ctx.before, (entry) => entry.category).map((group) => [group.key, group.amount]));
  const current = new Map(grouped(ctx.entries, (entry) => entry.category).map((group) => [group.key, group.amount]));
  const [driver] = [...new Set([...current.keys(), ...then.keys()])]
    .map((id) => ({ id, now: current.get(id) ?? 0, before: then.get(id) ?? 0 }))
    .sort((x, y) => (more ? y.now - y.before - (x.now - x.before) : x.now - x.before - (y.now - y.before)));

  const projected = picture.early ? null : picture.projectedLeft;
  const short = !same && more && projected !== null && projected < 0;
  const spare = !same && !more && projected !== null && projected >= 0;
  let verdict: string;
  if (same) verdict = t("تقريباً زي الشهر اللي فات في نفس الأيام.", "About the same as the same days last month.");
  else {
    const amount = f.say("الفرق", Math.abs(gap));
    const percent = share(Math.abs(gap), before);
    // A share only when it means something and no third sentence brings a figure of its own.
    const pct = more && !short && percent >= 5 && percent <= 200 ? ` (${f.say("نسبة الفرق", percent, "percent")})` : "";
    verdict = more
      ? t(`أيوه، أكتر بـ ${amount}${pct} عن نفس الأيام من الشهر اللي فات.`, `Yes, ${amount}${pct} more than the same days last month.`)
      : t(`لأ، أقل بـ ${amount} عن نفس الأيام من الشهر اللي فات.`, `No, ${amount} less than the same days last month.`);
  }
  const rest: string[] = [];
  const name = driver ? arabicDisplayName(driver.id) : "";
  if (driver && !same) {
    const nowText = f.say(`${name} الدورة دي`, driver.now);
    const cat = category(a, driver.id);
    if (driver.before > 0) {
      const beforeText = f.say(`${name} قبلها`, driver.before);
      rest.push(t(`أكبر فرق في ${cat}: ${nowText} بدل ${beforeText}.`, `The biggest difference is ${cat}: ${nowText} instead of ${beforeText}.`));
    } else rest.push(t(`أكبر فرق في ${cat}: ${nowText}، بعد ما كان صفر.`, `The biggest difference is ${cat}: ${nowText}, up from nothing.`));
  }
  if (short) {
    const missing = f.say("العجز المتوقع", -projected);
    rest.push(t(`وبالمعدل ده الشهر هيقفل ناقص ${missing}.`, `At this pace the month ends ${missing} short.`));
  } else if (!same && more && projected !== null) rest.push(t("ولسه في حدود دخلك.", "You are still within your income."));
  else if (spare) {
    const left = f.say("المتوقع يفضل", projected);
    rest.push(t(`وبالمعدل ده هيفضل معاك حوالي ${left}.`, `At this pace about ${left} will be left.`));
  }
  return {
    verdict,
    rest,
    blocks: factCard(ctx, "compare", "مقارنة بالشهر اللي فات", [
      { label: "الدورة دي", value: now },
      { label: "نفس الأيام اللي فاتت", value: before },
      { label: "الفرق", value: Math.round(Math.abs(gap)) },
      ...(driver ? [{ label: `${name} دلوقتي`, value: driver.now }, { label: `${name} قبلها`, value: driver.before }] : []),
    ]),
  };
}

export function subscriptions(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const entries = [...subscriptionEntries(ctx)].sort((x, y) => y.amount - x.amount);
  const total = totalOf(entries);
  const charge = repeatedCharge(ctx);
  const likely =
    charge !== null && charge.entries.length === 2 && charge.entries.some((e) => e.fromBank) && charge.entries.some((e) => !e.fromBank);
  const paid = f.say("إجمالي الاشتراكات", total);
  const biggest = f.say(entries[0].label, entries[0].amount);
  const year = f.say("الاشتراكات في السنة", (total - (likely ? charge.amount : 0)) * 12);
  const rest = [
    t(
      `أكبرها ${entries[0].label} بـ ${biggest}، ولو كلها بتتكرر كل شهر تبقى ${year} في السنة.`,
      `The biggest is ${entries[0].label} at ${biggest}; if they all repeat monthly, that is ${year} a year.`,
    ),
  ];
  if (charge) {
    const times = timesWord(charge.entries.length, a.lang);
    rest.push(
      likely
        ? t(`وراجع «${charge.label}»: متسجل ${times}، وغالباً دفعة واحدة.`, `Check “${charge.label}” too: it is recorded ${times}, most likely one payment.`)
        : t(`وراجع «${charge.label}»: متسجل ${times} بنفس المبلغ.`, `Check “${charge.label}” too: it is recorded ${times} at the same amount.`),
    );
  } else {
    rest.push(t("لو فيه اشتراك مش بتستخدمه، إلغاؤه أسرع توفير.", "If there is one you don't use, cancelling it is the quickest saving."));
  }
  const shown = entries.length > 6 ? entries.slice(0, 5) : entries;
  const rows: Row[] = shown.map((entry) => ({ label: `${entry.label} · ${dayName(entry.day, "ar")}`, value: entry.amount }));
  if (entries.length > shown.length) rows.push({ label: "باقي الاشتراكات", value: totalOf(entries.slice(shown.length)) });
  return {
    verdict: t(`دفعت ${paid} في الاشتراكات الشهر ده.`, `You paid ${paid} for subscriptions this month.`),
    lines: cardLines(a, entries.map((entry) => ({ ar: entry.label, en: entry.label, value: entry.amount }))),
    rest,
    blocks: factCard(ctx, "subscriptions", "الاشتراكات", rows),
  };
}
