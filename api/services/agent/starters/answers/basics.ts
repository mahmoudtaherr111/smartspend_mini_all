/** The answers anyone can get, with nothing recorded: what the assistant does, recording, saving, prices, bank messages. */
import { SITE_GUIDE_ENGLISH } from "../../../site-guide/english";
import { STARTERS } from "../catalog";
import { factCard, type Row } from "../figures";
import { dayName } from "../words";
import { type Answer, type Answering, toStep } from "./shared";

export function whatCanYouDo(a: Answering): Answer {
  const { ctx, t } = a;
  const questions = STARTERS.filter((item) => !["what_can_you_do", "how_to_record", "bank_messages"].includes(item.id) && item.eligible(ctx))
    .sort((x, y) => y.score(ctx) - x.score(ctx))
    .slice(0, 2)
    .map((item) => item.text(ctx, a.lang));
  return {
    verdict: t(
      "بسجّل اللي بتصرفه، وبجاوبك على أي سؤال عن فلوسك، وبساعدك توفّر.",
      "I record what you spend, answer anything about your money, and help you save.",
    ),
    rest: [t("جرّب تكتب:", "Try typing:")],
    after: [t("قهوة 50 وأوبر 120", "coffee 50 and Uber 120"), ...questions].map((line) => `• ${line}`),
  };
}

export function howToRecord(a: Answering): Answer {
  return {
    verdict: a.t(
      "قولها زي ما بتحكيها: «قهوة 50 وأوبر 120»، والتصنيف عليّا.",
      "Just say it the way you would tell a friend: “coffee 50 and Uber 120”, and I sort it.",
    ),
    rest: [
      a.t(
        "تكتبها هنا، أو تدوس على المايك وتقولها، أو تبعت صورة الإيصال. آخر حاجة دفعتها كانت إيه، وبكام؟",
        "Type it here, press the mic and say it, or send a photo of the receipt. What was the last thing you paid for, and how much?",
      ),
    ],
  };
}

export function startSaving(a: Answering): Answer {
  const { ctx, figures: f, t } = a;
  const picture = ctx.picture;
  if (!picture || picture.incomeSource === "none") {
    return {
      verdict: t(
        "أبسط طريقة: أول ما المرتب ينزل، حوّل العُشر على جنب قبل ما تصرف.",
        "The simplest way: the day your salary arrives, move a tenth aside before you spend.",
      ),
      rest: [
        t("كده التوفير مش بيستنى اللي يفضل آخر الشهر. مرتبك كام في الشهر؟", "That way saving doesn't wait for what is left. What is your monthly salary?"),
      ],
    };
  }
  const saving = toStep(picture.income * 0.1, 50);
  const aside = f.say("الادخار من المرتب", saving);
  const rest = f.say("الباقي للشهر", picture.income - saving);
  const day = f.say("الباقي في اليوم", (picture.income - saving) / picture.period.daysTotal, "EGP/day");
  return {
    verdict: t(
      `أول ما المرتب ينزل، حوّل ${aside} على جنب قبل ما تصرف: ده العُشر.`,
      `The day your salary arrives, move ${aside} aside before you spend: that is a tenth.`,
    ),
    rest: [
      t(
        `الباقي ${rest}، يعني ${day} لكل حاجة. سجّل مصاريفك الشهر ده وأقولك تزوّد التوفير منين.`,
        `The rest is ${rest}, or ${day} for everything. Record your spending this month and I will show you where to save more.`,
      ),
    ],
    blocks: factCard(ctx, "start_saving", "ابدأ بعُشر المرتب", [
      { label: "الدخل", value: picture.income },
      { label: "حوّشه الأول", value: saving },
      { label: "الباقي للشهر", value: Math.round(picture.income - saving) },
    ], ""),
  };
}

interface MarketAnswerFact {
  label: string;
  value: number;
  as_of?: string;
  basis?: string;
  meta?: { side?: string; who?: string };
}

/** «من ساعة 2:30 النهارده» for the tool's "2026-12-22 14:30" (Cairo). */
function priceTime(a: Answering, asOf: string | undefined): string {
  const [day, clock] = String(asOf ?? "").split(" ");
  if (!clock) return "";
  if (day !== a.ctx.today) return a.t(`من يوم ${dayName(day, "ar")}`, `as of ${dayName(day, "en")}`);
  const [hour, minute] = clock.split(":");
  const short = `${Number(hour) % 12 || 12}:${minute}`;
  return a.t(`من ساعة ${short} النهارده`, `as of ${short} ${Number(hour) < 12 ? "am" : "pm"} today`);
}

export async function goldDollar(a: Answering): Promise<Answer | null> {
  const { t } = a;
  const read = async (args: Record<string, unknown>) => {
    const { response } = await a.runTool("market", args);
    if (!response.ok || !Array.isArray(response.facts)) return [];
    // What every fact shares is said once for the whole answer.
    return (response.facts as MarketAnswerFact[]).map((fact) => ({
      ...fact,
      as_of: fact.as_of ?? (response.as_of as string | undefined),
      basis: fact.basis ?? (response.basis as string | undefined),
    }));
  };
  const [fx, metals] = await Promise.all([read({ kind: "fx", asset: "usd" }), read({ kind: "gold" })]);
  const dollar =
    fx.find((fact) => fact.meta?.who === "cbe" && fact.meta.side === "sell") ?? fx.find((fact) => fact.meta?.side === "sell") ?? fx[0];
  const gold = metals.find((fact) => fact.label.startsWith("جرام") && fact.label.includes("21"));
  if (!dollar && !gold) return null;
  // Market prices are already in the ledger from the tool, with their own source.
  const usd = dollar ? a.figures.say("سعر الدولار", dollar.value) : "";
  const gram = gold ? a.figures.say("سعر جرام الدهب 21", gold.value) : "";
  const time = priceTime(a, (dollar ?? gold)!.as_of);
  const prices = !time ? "" : gold ? t(`الأسعار ${time}، ومن غير المصنعية.`, `Prices ${time}, before workmanship.`) : t(`السعر ${time}.`, `Price ${time}.`);
  let verdict: string;
  if (dollar && gold) verdict = t(`الدولار ${usd}، وجرام الدهب عيار 21 بـ ${gram}.`, `The dollar is at ${usd}, and a gram of 21-karat gold at ${gram}.`);
  else if (dollar) verdict = t(`الدولار ${usd}.`, `The dollar is at ${usd}.`);
  else verdict = t(`جرام الدهب عيار 21 بـ ${gram}.`, `A gram of 21-karat gold is at ${gram}.`);
  // Which price it is, only as far as the facts say.
  const which = !dollar
    ? ""
    : dollar.meta?.who === "cbe"
      ? t("وده سعر بيع الدولار في البنك المركزي.", "The dollar rate is the central bank's selling rate.")
      : dollar.basis === "reference"
        ? t("سعر الدولار ده متوسط السوق العالمي.", "The dollar rate is the world market average.")
        : "";
  const rows: Row[] = [...(dollar ? [{ label: dollar.label, value: dollar.value }] : []), ...(gold ? [{ label: gold.label, value: gold.value }] : [])];
  return {
    verdict,
    rest: [
      prices,
      which,
      !gold ? t("سعر الدهب مش متاح دلوقتي.", "The gold price is not available right now.") : "",
      !dollar ? t("سعر الدولار مش متاح دلوقتي.", "The dollar rate is not available right now.") : "",
    ],
    blocks: factCard(a.ctx, "gold_dollar", "الدولار والدهب", rows, ""),
  };
}

const BANK_TOPIC = "expenses:bank_messages";

export async function bankMessages(a: Answering): Promise<Answer | null> {
  const { t } = a;
  const { response, block } = await a.runTool("app_help", { topic: BANK_TOPIC });
  if (!Array.isArray(response.steps)) return null;
  const steps = a.lang === "en" ? SITE_GUIDE_ENGLISH[BANK_TOPIC].steps : (response.steps as string[]);
  const whatsapp = a.channel === "whatsapp";
  const screen = t("«عمليات البنك»", "“Bank transactions”");
  return {
    verdict: t(
      "بتشغّلها مرة واحدة، وبعدها رسايل البنك والمحفظة تتسجل لوحدها.",
      "You switch it on once, and then bank and wallet messages record themselves.",
    ),
    rest: [
      whatsapp
        ? t(`لو عملية محتاجة ردك هتلاقيها في ${screen}.`, `Anything that needs your answer waits in ${screen}.`)
        : t(`الخطوات تحت، ولو عملية محتاجة ردك هتلاقيها في ${screen}.`, `The steps are below; anything that needs your answer waits in ${screen}.`),
    ],
    after: whatsapp ? [t("الخطوات:", "Steps:"), ...steps.map((step, index) => `${index + 1}. ${step}`)] : [],
    blocks: block ? [block] : [],
  };
}
