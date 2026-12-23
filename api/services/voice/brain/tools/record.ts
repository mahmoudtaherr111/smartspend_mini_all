/**
 * Writing from a call: record_draft, change_draft, confirm and cancel.
 *
 * A spoken expense goes through the same parser as a typed one (`ai.parseExpense`), and its amounts are checked
 * twice: against the items the model understood, and against the numbers actually heard from the user. Any
 * disagreement becomes one question about that number. Nothing is written without a draft, the gate in
 * drafts.ts, and a result read back from the write itself; only then may the assistant say it is done.
 */
import { and, eq, sql } from "drizzle-orm";
import { aiActionMemory } from "../../../../../db/schema";
import { db } from "../../../../queries/connection";
import { isDatabaseBusy } from "../../../../queries/limits";
import type { ToolRunOutcome } from "../../gateway/call-session";
import {
  actionSummary,
  cancelAction,
  confirmAction,
  createGoalPayloadFromMessage,
  createPendingGoalAction,
  createPendingRuntimeAction,
  createPhase8PayloadFromMessage,
  goalSummary,
  validateGoalCreate,
  validateRuntimeAction,
  type GoalCreatePayload,
  type RuntimeActionName,
  type RuntimeActionPayload,
} from "../../../action-runtime";
import type { Draft, GateRefusal } from "../drafts";
import { spellAmount, spellCount } from "../spoken";
import { extractSpokenNumbers } from "../validator";
import { isRefund } from "../../../../../contracts/expense-save";
import { getFinanceCacheGen } from "../../../finance-semantic-layer/cache";
import { normalizeArabic } from "../../../../lib/unified-normalizer";
import {
  isTextChannel,
  num,
  renderModeOf,
  str,
  type BudgetStatus,
  type ParsedExpenseItem,
  type ToolContext,
  type VoiceTool,
} from "./types";
import { APP_ACTIONS, rememberCallAction, runAppAction } from "./app-actions";
import { missingFieldHints, runtimeFields } from "./action-fields";
import { COACH_ACTIONS, COACH_FIELDS_SCHEMA, coachDraft, executeCoachDraft } from "./coach";

interface ExpenseDraftPayload {
  businessId?: number;
  items: ParsedExpenseItem[];
  rawText: string;
  classificationLogId?: number;
  /** The waiting entry (a pending clarification) this draft finishes, closed once it is saved. */
  answers?: number;
}

interface ActionDraftPayload {
  actionName: RuntimeActionName;
  payload: RuntimeActionPayload;
  /**
   * The action runtime's pending action, created with the draft: every confirmation (a tap, a yes, a retry after a
   * reconnect) runs this one id, whose pending → confirmed step is atomic, so it runs once.
   */
  actionId: number;
}

interface UndoDraftPayload {
  ids: number[];
}

/** 15 and 50 sound alike in a noisy street; so do their thousands. */
export function confusableWith(amount: number): number | null {
  for (const scale of [1, 1000]) {
    const base = amount / scale;
    if (!Number.isInteger(base)) continue;
    if (base >= 13 && base <= 19) return (base - 10) * 10 * scale;
    if (base >= 30 && base <= 90 && base % 10 === 0)
      return (base / 10 + 10) * scale;
  }
  return null;
}

function sameAmounts(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const sorted = (list: number[]) =>
    [...list].map((n) => Math.round(n * 100)).sort((x, y) => x - y);
  const x = sorted(a);
  const y = sorted(b);
  return x.every((value, index) => value === y[index]);
}

const TYPE_LABEL: Record<string, string> = {
  income: "دخل",
  transfer: "تحويل",
  investment: "استثمار",
};

const operations = (count: number) =>
  spellCount(count, {
    one: "عملية واحدة",
    two: "عمليتين",
    few: "عمليات",
    many: "عملية",
  });

function lineFor(item: ParsedExpenseItem): {
  label: string;
  amount: number;
  detail?: string;
} {
  const what =
    item.subCategory && item.subCategory !== "عام"
      ? item.subCategory
      : item.category;
  // A refund is money back into a category, never new spending in it; the card and the read-back say so.
  const kind = isRefund(item)
    ? "مرتجع"
    : item.type === "transfer" && item.direction
      ? item.direction === "incoming"
        ? "تحويل ليك"
        : "تحويل منك"
      : TYPE_LABEL[item.type];
  const person = item.personName ? ` (${item.personName})` : "";
  return {
    label: kind ? `${kind}: ${what}${person}` : `${what}${person}`,
    amount: item.amount,
    detail: item.description || undefined,
  };
}

/** How far back a new recording is compared with what the same conversation already saved. */
const REPEAT_WINDOW_MS = 30 * 60_000;

/**
 * The lines this conversation saved in the last half hour that a new recording repeats (same line, same amount). In
 * the chat a correction typed as the whole sentence again («لا الأوبر كان 120 مش 140») or a question the model took
 * for a recording («كده صرفت كام النهارده؟») saved every line a second and a third time (2026-12-17): a repeat is
 * never saved by itself, it waits for the user to say it is new.
 */
function repeatsOfSaved(items: ParsedExpenseItem[], ctx: ToolContext): Array<{ label: string; amount: number }> {
  const since = ctx.now().getTime() - REPEAT_WINDOW_MS;
  const saved = ctx.drafts
    .snapshot()
    .drafts.filter((draft) => draft.kind === "expenses" && draft.status === "executed" && (draft.settledAt ?? 0) >= since)
    .flatMap((draft) => draft.lines);
  return items
    .map(lineFor)
    .filter((line) => saved.some((done) => done.label === line.label && done.amount !== undefined && Math.abs(done.amount - line.amount) < 0.5))
    .map((line) => ({ label: line.label, amount: line.amount }));
}

/**
 * What a draft line is called aloud: the user's own word for it when the reader kept one («فطار»), else the category,
 * after its kind when it is not plain spending («مرتجع جزمة»). The category is on the card.
 */
function spokenWhat(item: ParsedExpenseItem): string {
  const line = lineFor(item);
  const own = item.description?.trim();
  const what = own && own.length <= 30 ? own : line.label.replace(/^[^:]+:\s*/, "");
  const kind = line.label.includes(":") ? line.label.split(":")[0] : "";
  return kind && !what.startsWith(kind) ? `${kind} ${what}` : what;
}

/** A total is only said for items of one kind: spending plus a refund, or income plus spending, has no single sum. */
function draftTotal(items: ParsedExpenseItem[]): number | undefined {
  const kinds = new Set(
    items.map((item) => `${item.type}:${item.direction ?? ""}`),
  );
  return kinds.size === 1
    ? items.reduce((sum, item) => sum + item.amount, 0)
    : undefined;
}

function refusalAdvice(reason: GateRefusal): string {
  switch (reason) {
    case "no_yes":
      return "لسه مفيش موافقة واضحة بعد ما عرضت المسودة. اسأل سؤال تأكيد قصير، أو قوله يدوس تأكيد على الكارت.";
    case "changed":
      return "المستخدم غيّر حاجة أو قال لأ. اعمل مسودة جديدة بالتعديل واعرضها تاني.";
    case "expired":
      return "المسودة خلصت صلاحيتها. اعرضها تاني لو لسه عايزها.";
    case "not_latest":
      return "دي مش آخر مسودة. اشتغل على آخر مسودة بس.";
    case "not_presented":
      return "لسه ماعرضتش المسودة على المستخدم. اقراها له واسأله الأول.";
    case "not_pending":
      return "المسودة دي اتنفذت أو اتلغت أو بتتنفذ دلوقتي؛ متنفذهاش تاني.";
    default:
      return "المسودة دي مش متاحة. اعمل مسودة جديدة لو لسه مطلوب.";
  }
}

/** How long a clarification can auto-attach to a follow-up answer when the model omits `clarification_id`. */
const VOICE_CLARIFICATION_CARRY_MS = 90_000;
const TEXT_CLARIFICATION_CARRY_MS = 30 * 60_000;
const VOICE_HEARD_WINDOW_MS = 45_000;
const TEXT_HEARD_WINDOW_MS = 30 * 60_000;

function formatAmountForChannel(amount: number, ctx: ToolContext): string {
  if (isTextChannel(ctx)) {
    const rounded = Math.round(amount * 100) / 100;
    return `${rounded.toLocaleString("en-US", { maximumFractionDigits: Number.isInteger(rounded) ? 0 : 2 })} جنيه`;
  }
  return spellAmount(amount, { exact: true }).text;
}
const DATE_PHRASE = /(?:^|\s)(?:امبارح|امس|أول\s+امبارح|اول\s+امبارح|النهارده|النهاردة|اليوم|يوم\s+\S+|بتاريخ|الاسبوع|الأسبوع)(?=\s|$)/;
const TOPIC_SWITCH = /(?:^|\s)(?:لا|لاء|سيبك|انسي|انسى|كنسل|بلاش|حاجة\s+تانية|حاجه\s+تانيه|موضوع\s+تاني)(?=\s|$)/;

/**
 * True when `words` is unambiguously answering an in-call clarification (e.g. "صرفت امبارح 100 جنيه" ->
 * "جبت بيهم آيس كريم بـ مية جنيه"): no topic switch, no date of its own, and either no amount or only amounts already
 * in the original sentence, while the original carried a date or amount that would otherwise be lost.
 */
function answersPendingClarification(words: string, original: string): boolean {
  const normWords = normalizeArabic(words);
  const normOrig = normalizeArabic(original);
  if (!normWords || !normOrig || TOPIC_SWITCH.test(normWords)) return false;
  if (normWords.includes(normOrig)) return false;
  if (DATE_PHRASE.test(normWords)) return false;
  const origAmounts = extractSpokenNumbers(original).filter((n) => n.value > 0).map((n) => n.value);
  const wordAmounts = extractSpokenNumbers(words).filter((n) => n.value > 0).map((n) => n.value);
  const origHasDate = DATE_PHRASE.test(normOrig);
  if (!origHasDate && origAmounts.length === 0) return false;
  if (wordAmounts.length === 0) return true;
  if (!origHasDate) return false;
  return wordAmounts.every((amt) => origAmounts.some((orig) => Math.abs(orig - amt) < 0.5));
}

function alreadyIncludesSupplement(words: string, supplement: string): boolean {
  const normWords = normalizeArabic(words);
  const normSup = normalizeArabic(supplement);
  return Boolean(normSup) && normWords.includes(normSup);
}

// ─── record_draft ───────────────────────────────────────────────────

async function recordDraft(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolRunOutcome> {
  const words = str(args.words, 500);
  if (!words)
    return {
      response: {
        ok: false,
        error: "missing_words",
        say: "اطلب من المستخدم يقول المصروف تاني.",
      },
    };
  const normalized = normalizeArabic(words);
  // Paying or returning something "للمحل" describes a merchant too; it does not by itself name the user's ledger.
  const namesBusiness =
    /(?:^|\s)(?:للمشروع|للورشه|للبزنس|لمشروعي|حساب المشروع|حساب المحل|مصاريف المحل|مصروفات المحل|مصاريف المشروع|مصاريف الشغل|ايجار المحل)(?=\s|$)/.test(
      normalized,
    );
  const namesPersonal =
    /(?:^|\s)(?:شخصي|شخصيه|شخصيه|لنفسي|لحسابي الشخصي)(?=\s|$)/.test(normalized);
  if (
    (namesBusiness && (!args.scope || args.scope === "personal")) ||
    (namesPersonal && args.scope === "business") ||
    (namesBusiness && namesPersonal)
  ) {
    return {
      response: {
        ok: false,
        needs: "ledger_scope",
        say: "اسأل ده لمشروعه ولا لحسابه الشخصي. لو فيهم الاتنين، سجل كل حساب لوحده وبموافقته.",
      },
    };
  }
  const business =
    args.scope === "business" ? await ctx.app.business(ctx.identity) : null;
  if (business === "none" || business === "not_in_plan") {
    return {
      response: {
        ok: false,
        error: "business_unavailable",
        say: "التسجيل للمشروع مش متاح دلوقتي. متسجلوش في حسابه الشخصي.",
      },
    };
  }
  const understood = Array.isArray(args.items)
    ? args.items
        .map((item) => num((item as Record<string, unknown>)?.amount))
        .filter((n): n is number => n !== undefined && n > 0)
    : [];

  // An answer to an entry left waiting from before (money_query pending) or from an earlier clarify in this call:
  // combine the original words (which often carry the date like «امبارح» or the amount) with the answer in brackets.
  const textChannel = isTextChannel(ctx);
  const carryMs = textChannel ? TEXT_CLARIFICATION_CARRY_MS : VOICE_CLARIFICATION_CARRY_MS;
  const explicitClarificationId = num(args.clarification_id);
  const inCallPending = ctx.pendingClarification?.current ?? null;
  const freshInCall =
    inCallPending &&
    !inCallPending.restateSentence &&
    ctx.now().getTime() - inCallPending.at <= carryMs
      ? inCallPending
      : null;
  const autoPending =
    explicitClarificationId === undefined && freshInCall && answersPendingClarification(words, freshInCall.words)
      ? freshInCall
      : null;
  const clarificationId = explicitClarificationId ?? autoPending?.id;
  const waiting =
    explicitClarificationId !== undefined
      ? await ctx.app.waitingEntry(ctx.identity, explicitClarificationId)
      : null;
  if (explicitClarificationId !== undefined && !waiting) {
    return {
      response: {
        ok: false,
        error: "not_waiting",
        say: "العملية دي مابقتش مستنية رد (اتسجلت أو اتقفلت). اسأله لو لسه عايز يسجلها.",
      },
    };
  }
  const rawSupplement = waiting
    ? waiting.restateSentence
      ? undefined
      : waiting.words
    : autoPending?.words;
  const supplement =
    rawSupplement && !alreadyIncludesSupplement(words, rawSupplement)
      ? rawSupplement
      : undefined;
  const text = supplement ? `${supplement} (${words})` : words;

  const parseScope = business || ctx.channel
    ? {
        ...(business ? { businessId: business.id } : {}),
        ...(ctx.channel ? { channel: ctx.channel } : {}),
        ...(ctx.spoken ? { spoken: true } : {}),
      }
    : undefined;
  const parsed = parseScope
    ? await ctx.app.parseExpense(ctx.identity, text, parseScope)
    : await ctx.app.parseExpense(ctx.identity, text);
  const parseCost = parsed.costUsd && parsed.costUsd > 0 ? { costUsd: parsed.costUsd } : {};
  if (parsed.noticeOnly) {
    if (ctx.pendingClarification) ctx.pendingClarification.current = null;
    return {
      ...parseCost,
      response: { ok: false, error: "no_transaction", say: parsed.clarificationQuestion ?? "مفيش عملية للتسجيل." },
    };
  }
  // The parser opens a question on the home screen; the call asks it itself and closes it once recorded.
  if (parsed.clarificationId)
    ctx.openClarifications.push(parsed.clarificationId);
  if (parsed.decision === "clarify" || parsed.items.length === 0) {
    if (ctx.pendingClarification && parsed.clarificationId) {
      ctx.pendingClarification.current = {
        id: parsed.clarificationId,
        words: text,
        at: ctx.now().getTime(),
        ...(parsed.restateSentence ? { restateSentence: true } : {}),
      };
    }
    return {
      ...parseCost,
      response: {
        ok: false,
        needs: "clarification",
        question: parsed.clarificationQuestion ?? "ممكن توضح المبلغ والحاجة؟",
        say:
          "لسه مفيش حاجة اتسجلت ولا فيه مسودة. اسأل السؤال ده بكلامك، ولما يجاوب نادي record_draft تاني " +
          (parsed.clarificationId
            ? `ومعاه clarification_id=${parsed.clarificationId} وردّه (أو الجملة كاملة بالتاريخ والمبلغ).`
            : "بالجملة كاملة بالتاريخ والمبلغ."),
        clarification_id: parsed.clarificationId ?? null,
      },
    };
  }
  if (ctx.pendingClarification) ctx.pendingClarification.current = null;

  const amounts = parsed.items.map((item) => item.amount);
  // Numbers the user typed in a waiting entry are theirs as much as the ones just said.
  const heardWindowMs = textChannel ? TEXT_HEARD_WINDOW_MS : VOICE_HEARD_WINDOW_MS;
  const heard = [
    ...extractSpokenNumbers(
      ctx.drafts.wordsSince(ctx.now().getTime() - heardWindowMs),
    ),
    ...(supplement ? extractSpokenNumbers(supplement) : []),
  ].map((n) => n.value);
  const unheard = heard.length
    ? amounts.filter(
        (amount) => !heard.some((value) => Math.abs(value - amount) < 0.5),
      )
    : [];
  const modelDisagrees =
    understood.length > 0 && !sameAmounts(understood, amounts);
  // The words carry a number the user never said while every amount the model understood is one they did: the
  // model misquoted them ("لا قصدي خمسين" sent as "خمسمية عيش"). That is not the user's doubt to settle; the model
  // sends their words again, and the new draft goes through these same checks.
  const misquoted =
    unheard.length > 0 &&
    understood.length > 0 &&
    understood.every((amount) => heard.some((value) => Math.abs(value - amount) < 0.5));
  if (misquoted) {
    return {
      ...parseCost,
      response: {
        ok: false,
        needs: "user_words",
        say:
          `الـwords فيها ${unheard.map((amount) => spellAmount(amount, { exact: true }).text).join(" و")} والمستخدم ماقالهوش. ` +
          "نادي record_draft تاني والـwords بكلام المستخدم نفسه زي ما قاله، من غير ما تسأله.",
      },
    };
  }
  if (unheard.length || modelDisagrees) {
    const doubtful = unheard.length ? unheard : amounts;
    return {
      ...parseCost,
      response: {
        ok: false,
        needs: "confirm_amounts",
        amounts: doubtful.map((amount) => ({
          amount,
          say: spellAmount(amount, { exact: true }).text,
          or:
            confusableWith(amount) === null
              ? null
              : spellAmount(confusableWith(amount)!, { exact: true }).text,
        })),
        say:
          "لسه مفيش حاجة اتسجلت ولا فيه مسودة. اتأكد من الرقم ده بس بسؤال قصير (مثلاً «خمستاشر ولا خمسين؟»)، ولما يرد " +
          "نادي record_draft تاني والـwords جملة فيها الرقم اللي أكده بس (مثلاً «دفعت خمسة وسبعين دوا»)، مش نفس الجملة اللي فيها الرقمين.",
      },
    };
  }

  // A topic the user dropped while the parse ran leaves no draft behind.
  ctx.signal.throwIfAborted();
  const draft = ctx.drafts.add<ExpenseDraftPayload>({
    kind: "expenses",
    title:
      (parsed.items.length === 1
        ? isRefund(parsed.items[0])
          ? "تسجيل مرتجع"
          : "تسجيل مصروف"
        : `تسجيل ${operations(parsed.items.length)}`) +
      (business ? ` — مشروع ${business.name}` : ""),
    lines: parsed.items.map(lineFor),
    total: draftTotal(parsed.items),
    payload: {
      ...(business ? { businessId: business.id } : {}),
      items: parsed.items,
      rawText: text,
      classificationLogId: parsed.classificationLogId,
      ...(clarificationId !== undefined && (waiting || autoPending) ? { answers: clarificationId } : {}),
    },
  });

  ctx.ledger.nextBatch();
  const mode = renderModeOf(ctx);
  const items = parsed.items.map((item, index) => {
    const fact = ctx.ledger.add({
      id: `${draft.id}_${index}`,
      label: lineFor(item).label,
      value: item.amount,
      source: "draft",
      exact: true,
    });
    return {
      what: fact.label,
      ...(mode === "voice" ? { said_as: spokenWhat(item), say: fact.say } : { value: item.amount }),
      ref: fact.ref,
      ...(item.date ? { date: item.date } : {}),
      ...(item.walletName ? { wallet: item.walletName } : {}),
    };
  });
  const total =
    draft.total === undefined
      ? null
      : ctx.ledger.add({
          id: `${draft.id}_total`,
          label: "الإجمالي",
          value: draft.total,
          source: "draft",
          exact: true,
        });
  // A typed number is no sound-alike, so double_check applies to spoken voice calls only.
  const doubleCheck = textChannel
    ? []
    : parsed.items
        .filter((item) => confusableWith(item.amount) !== null)
        .map((item) => spellAmount(item.amount, { exact: true }).text);

  // Text channels save what the reader found clear at once (the owner's decision for chat and WhatsApp); the call
  // still reads every draft back. A repeat of what this conversation just saved waits for the user instead.
  const repeats = textChannel ? repeatsOfSaved(parsed.items, ctx) : [];
  if (textChannel && parsed.decision === "auto_save" && !repeats.length) {
    const gate = ctx.drafts.gate(draft.id, true);
    if (gate.ok) {
      const result = await executeDraft(gate.draft, ctx);
      const settled = ctx.drafts.get(draft.id) ?? draft;
      if (result.ok) {
        return {
          ...parseCost,
          response: {
            ok: true,
            saved: true,
            items: items.map((item) => ({
              what: item.what,
              ref: item.ref,
              ...(item.date ? { date: item.date } : {}),
              ...(item.wallet ? { wallet: item.wallet } : {}),
            })),
            ...(total ? { total_ref: total.ref } : {}),
            scope: business ? `مشروع ${business.name}` : "الحساب الشخصي",
            say: "اتسجل خلاص. قول اللي اتسجل في سطر قصير بالـref، والتراجع في الإيصال تحت.",
          },
          card: ctx.drafts.card(settled),
        };
      }
      return {
        ...parseCost,
        response: result.unknown
          ? {
              ok: false,
              error: "unknown_outcome",
              say: "قول إنك مش متأكد إنه اتحفظ، وإنه يبص على سجله قبل ما يعيده. متقولش إنه ماتسجلش.",
            }
          : { ok: false, error: "save_failed", say: "التسجيل ماتمش. قول كده بوضوح واعرض تحاول تاني." },
        card: ctx.drafts.card(settled),
      };
    }
  }

  return {
    ...parseCost,
    response: {
      ok: true,
      draft_id: draft.id,
      items,
      scope: business ? `مشروع ${business.name}` : "الحساب الشخصي",
      ...(parsed.items.length > 1 && total
        ? mode === "voice"
          ? { total_say: total.say }
          : { total_ref: total.ref }
        : {}),
      ...(parsed.items.some(isRefund)
        ? {
            refund:
              "فيه مرتجع: فلوس رجعتلك وبتتخصم من مصروف الفئة، مش مصروف جديد.",
          }
        : {}),
      ...(doubleCheck.length ? { double_check: doubleCheck } : {}),
      ...(repeats.length ? { repeats_saved: repeats.map((line) => line.label) } : {}),
      say:
        repeats.length
          ? "لسه ماتسجلش، لأن فيه سطور زي اللي اتسجل في المحادثة دي من شوية بالظبط (repeats_saved). لو المستخدم بيصحح حاجة " +
            "اتسجلت، ده amend_receipt على السطر ده، مش تسجيل جديد، والمسودة دي تتساب. لو كان بيسأل سؤال، جاوب سؤاله بس. " +
            "ولو قال إنها عملية جديدة فعلاً، اسأله بسطر واحد: «دي غير اللي سجلناه من شوية؟ أسجلها تاني؟»."
          : ((textChannel
          ? `لسه ماتسجلش. اسأل بسطر قصير: «أسجّل ${items.map((item, idx) => `{{${item.ref}}} ${spokenWhat(parsed.items[idx])}`).join(" و")}${business ? " للمشروع" : ""}؟».`
          : `لسه ماتسجلش. اسأل بجملة قصيرة: «أسجّل ${items.map((item, idx) => `${(item as { say?: string }).say ?? ""} جنيه ${spokenWhat(parsed.items[idx])}`).join(" و")}${business ? " للمشروع" : ""}؟».`) +
        (doubleCheck.length ? " وضح أرقام double_check عشان متتلخبطش." : "")),
    },
    card: ctx.drafts.card(draft),
  };
}

// ─── change_draft ───────────────────────────────────────────────────

const ACTIONS: Record<string, RuntimeActionName> = {
  goal_create: "goal.create",
  goal_update: "goal.update",
  budget_create: "budget.create",
  wallet_create: "wallet.create",
  wallet_update: "wallet.update",
  profile_update: "profile.update",
  recategorize: "expense.recategorize",
};

/** Age and gender are never stored (the owner's decision), whatever the call hears. */
const FORBIDDEN_PROFILE_KEYS =
  /^(age|gender|sex|birth|dateofbirth|dob|birthyear|السن|العمر|النوع)$/i;

function scrubProfile(payload: RuntimeActionPayload): RuntimeActionPayload {
  const record = payload as { patch?: Record<string, unknown> };
  if (!record.patch) return payload;
  const patch = Object.fromEntries(
    Object.entries(record.patch).filter(
      ([key]) => !FORBIDDEN_PROFILE_KEYS.test(key),
    ),
  );
  return { ...(payload as object), patch } as RuntimeActionPayload;
}

async function changeDraft(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolRunOutcome> {
  const action = String(args.action ?? "");
  if (action === "undo_last") {
    const last = ctx.drafts.latestExecuted("expenses");
    if (!last?.resultIds?.length) {
      return {
        response: {
          ok: false,
          error: "nothing_to_undo",
          say: isTextChannel(ctx)
            ? "مفيش حاجة اتسجلت في المحادثة دي أقدر ألغيها. الحاجات القديمة بتتلغي من شاشة المصاريف."
            : "مفيش حاجة اتسجلت في المكالمة دي أقدر ألغيها. الحاجات القديمة بتتلغي من شاشة المصاريف.",
        },
      };
    }
    const draft = ctx.drafts.add<UndoDraftPayload>({
      kind: "undo",
      title: "إلغاء آخر تسجيل",
      lines: last.lines,
      total: last.total,
      payload: { ids: last.resultIds },
    });
    return {
      response: {
        ok: true,
        draft_id: draft.id,
        undo: last.lines.map((line) => line.label),
        say: "اسأل يأكد إنه عايز يلغي التسجيل ده.",
      },
      card: ctx.drafts.card(draft),
    };
  }

  if ((COACH_ACTIONS as readonly string[]).includes(action)) {
    if (!ctx.coach)
      return {
        response: {
          ok: false,
          error: "not_by_voice",
          say: "دي مش بتتعمل من المكالمة. قوله يعملها من الشاشة بتاعتها.",
        },
      };
    const fields =
      args.fields &&
      typeof args.fields === "object" &&
      !Array.isArray(args.fields)
        ? (args.fields as Record<string, unknown>)
        : {};
    const built = await coachDraft(action, fields, ctx);
    if (!built || "refuse" in built)
      return {
        response: {
          ok: false,
          error: "missing_fields",
          say: built?.refuse ?? "محتاج تفاصيل أكتر.",
          ...(built && "refuse" in built && built.choices ? { choices: built.choices } : {}),
        },
      };
    ctx.signal.throwIfAborted();
    const draft = ctx.drafts.add({
      kind: "coach",
      title: built.title,
      lines: built.lines,
      payload: built.payload,
      edits: built.payload.op === "budget_update",
    });
    // As for an action draft: the read-back names the draft's own amount («خليها 3000» on an existing budget was
    // read back as 7,551.8, 2026-12-18).
    const coachAmount = built.lines.map((line) => line.amount).find((value): value is number => value !== undefined && value > 0);
    ctx.ledger.nextBatch();
    const coachFact =
      coachAmount !== undefined ? ctx.ledger.add({ id: `${draft.id}_amount`, label: "مبلغ المسودة", value: coachAmount, source: "draft", exact: true }) : null;
    return {
      response: {
        ok: true,
        draft_id: draft.id,
        summary: built.title,
        ...(coachFact ? { amount_ref: coachFact.ref } : {}),
        say:
          "لسه ماتحفظش. اقرا الملخص بجملة" +
          (coachFact ? ` فيها المبلغ بالـref ده بالظبط {{${coachFact.ref}}} (مش أي رقم تاني)` : "") +
          " واسأل سؤال واحد. متقولش إنه اتحفظ قبل ما confirm يرجع ok.",
      },
      card: ctx.drafts.card(draft),
    };
  }

  const actionName = ACTIONS[action];
  if (!actionName) {
    return {
      response: {
        ok: false,
        error: "not_by_voice",
        say: "دي مش بتتعمل من المكالمة. قوله يعملها من الشاشة بتاعتها.",
      },
    };
  }
  const runtime = {
    userId: ctx.identity.userId,
    userType: ctx.identity.userType,
    userPlan: ctx.identity.plan,
  };
  const words = str(args.words, 400) ?? "";
  // The call's fields (title, amount, limit, end_day, ids from a read) in the runtime's own keys; a field set that
  // names nothing the runtime uses falls back to the user's words, as before.
  const mapped =
    args.fields &&
    typeof args.fields === "object" &&
    !Array.isArray(args.fields)
      ? runtimeFields(action, args.fields as Record<string, unknown>)
      : null;
  const fields =
    mapped && Object.keys(mapped.payload).length
      ? (mapped.payload as RuntimeActionPayload)
      : null;
  // A goal's target, a budget's limit or a wallet's balance is the user's number or one read in the call, never one
  // the model made up; the same rule coach drafts follow.
  // Checked once the payload is known and an existing budget has been pointed to, before anything is made durable.
  const unheard = fields ? mapped!.amounts.filter((value) => !ctx.ledger.allows(value, false)) : [];
  let payload: RuntimeActionPayload | null = null;
  try {
    if (actionName === "goal.create") {
      const candidate =
        (fields as GoalCreatePayload | null) ??
        createGoalPayloadFromMessage(words);
      payload = candidate ? await validateGoalCreate(runtime, candidate) : null;
    } else {
      const candidate =
        fields ??
        (createPhase8PayloadFromMessage(words)?.actionName === actionName
          ? createPhase8PayloadFromMessage(words)!.payload
          : null);
      payload = candidate
        ? await validateRuntimeAction(
            runtime,
            actionName,
            actionName === "profile.update"
              ? scrubProfile(candidate)
              : candidate,
          )
        : null;
    }
  } catch (error) {
    const missing = missingFieldHints(error);
    return {
      response: {
        ok: false,
        error: "invalid",
        ...(missing.length ? { missing } : {}),
        say: missing.length
          ? `ناقص: ${missing.join("، ")}. هات الناقص من القراية أو اسأل المستخدم عنه بس.`
          : error instanceof Error
            ? "في بيانات ناقصة أو غلط. اسأل عن الناقص بس."
            : "اسأل عن الناقص بس.",
      },
    };
  }
  // In a coach call an existing budget is changed with budget_update; budget_create would add a second one for the
  // same category beside it (the evaluation's "أقلل ميزانية الأكل لألف وخمسمية" came as budget_create).
  if (actionName === "budget.create" && ctx.coach) {
    const budgets = await ctx.app.listBudgets(ctx.identity).catch(() => [] as BudgetStatus[]);
    const category = payload ? (payload as { category?: string | null }).category ?? null : null;
    const same = category ? budgets.find((budget) => budget.category === category) : undefined;
    if (same || (!payload && budgets.length)) {
      const listed = (same ? [same] : budgets)
        .slice(0, 6)
        .map((budget) => `${budget.title} (budget_id ${budget.id}، الحد ${budget.limit})`)
        .join("، ");
      return {
        response: {
          ok: false,
          error: same ? "budget_exists" : "missing_fields",
          say: same
            ? `فيه ميزانية للبند ده بالفعل: ${listed}. لتغيير حدها أو وقفها استخدم change_draft budget_update بالـbudget_id ده، مش budget_create.`
            : `الميزانيات الموجودة: ${listed}. لو المستخدم بيغير واحدة منهم استخدم change_draft budget_update بالـbudget_id؛ budget_create بس لبند مالوش ميزانية، وتفاصيله في fields.`,
        },
      };
    }
  }
  if (!payload)
    return {
      response: {
        ok: false,
        error: "missing_fields",
        say: "محتاج تفاصيل أكتر. اسأل عن الناقص بس بسؤال واحد.",
      },
    };
  if (unheard.length) {
    return {
      response: {
        ok: false,
        error: "unknown_amount",
        say: `المبلغ ${unheard.join("، ")} مش من كلام المستخدم ولا من رقم اتقرا. اسأله عن المبلغ بسؤال واحد.`,
      },
    };
  }

  const summary =
    actionName === "goal.create"
      ? goalSummary(payload as GoalCreatePayload)
      : actionSummary(actionName, payload);
  ctx.signal.throwIfAborted();
  const prior = ctx.drafts.latestPending();
  if (prior && prior.kind === "action") {
    await dropRuntimeAction(prior, ctx);
  }
  // Actions handled directly through APP_ACTIONS (budget.create, wallet.create/update) run through the app's own
  // procedures and never need a throwaway pending row in ai_pending_actions.
  const actionId = APP_ACTIONS[actionName]
    ? 0
    : Number(
        (actionName === "goal.create"
          ? await createPendingGoalAction(runtime, payload as GoalCreatePayload)
          : await createPendingRuntimeAction(runtime, actionName, payload)
        ).action.id,
      );
  const draft = ctx.drafts.add<ActionDraftPayload>({
    kind: "action",
    title: summary,
    lines: [{ label: summary }],
    payload: { actionName, payload, actionId },
    edits: actionName.endsWith(".update"),
  });
  // The draft's amount as a fact of its own, so the read-back names the figure the draft holds: «خليها 3000» was read
  // back as 18,000, a figure of the month picture (2026-12-17).
  const draftAmount = [
    (payload as { monthlyLimit?: unknown }).monthlyLimit,
    (payload as { targetAmount?: unknown }).targetAmount,
    (payload as { amount?: unknown }).amount,
    (payload as { balance?: unknown }).balance,
  ]
    .map((value) => num(value))
    .find((value): value is number => value !== undefined && value > 0);
  ctx.ledger.nextBatch();
  const amountFact =
    draftAmount !== undefined ? ctx.ledger.add({ id: `${draft.id}_amount`, label: "مبلغ المسودة", value: draftAmount, source: "draft", exact: true }) : null;
  return {
    response: {
      ok: true,
      draft_id: draft.id,
      summary,
      ...(amountFact ? { amount_ref: amountFact.ref } : {}),
      say: amountFact
        ? `لسه ماتعملش. اعرض الملخص بجملة فيها المبلغ بالـref ده بالظبط {{${amountFact.ref}}} (مش أي رقم تاني) واسأل سؤال تأكيد واحد.`
        : "لسه ماتعملش. اعرض الملخص بجملة واسأل سؤال تأكيد واحد.",
    },
    card: ctx.drafts.card(draft),
  };
}

// ─── Executing a draft (voice or tap) ───────────────────────────────

async function execute(
  draft: Draft,
  ctx: ToolContext,
): Promise<{ ok: boolean; message: string }> {
  if (draft.kind === "expenses") {
    const payload = draft.payload as ExpenseDraftPayload;
    const saveItems = payload.items.map((item, index) => ({
      ...item,
      ...(payload.businessId ? { businessId: payload.businessId } : {}),
      rawText: payload.rawText,
      classificationLogId: payload.classificationLogId,
      clientRequestId: `vc:${ctx.identity.callId}:${draft.id}:${index}`.slice(
        0,
        64,
      ),
    }));
    const { ids } = ctx.channel
      ? await ctx.app.saveExpenses(ctx.identity, saveItems, { channel: ctx.channel })
      : await ctx.app.saveExpenses(ctx.identity, saveItems);
    const closes = [
      ...ctx.openClarifications.splice(0),
      ...(payload.answers !== undefined ? [payload.answers] : []),
    ];
    if (closes.length) {
      await Promise.all(
        closes.map((id) =>
          ctx.app.dismissClarification(ctx.identity, id).catch(() => undefined),
        ),
      );
    }
    // The batch is one transaction: all of it or none. No row found means it was not written.
    if (ids.length !== payload.items.length) throw new Error("save_incomplete");
    const message =
      payload.items.length === 1
        ? `اتسجل ${lineFor(payload.items[0]).label} بـ ${formatAmountForChannel(payload.items[0].amount, ctx)}`
        : draft.total === undefined
          ? `اتسجلت ${operations(payload.items.length)}`
          : `اتسجلت ${operations(payload.items.length)} بإجمالي ${formatAmountForChannel(draft.total, ctx)}`;
    ctx.drafts.settle(draft.id, "executed", { resultIds: ids, message });
    await rememberCallWrite(ctx, draft.id, ids, message);
    await recordsChanged(ctx);
    return { ok: true, message };
  }
  if (draft.kind === "undo") {
    const ids = (draft.payload as UndoDraftPayload).ids;
    const { deleted } = await ctx.app.deleteExpenses(ctx.identity, ids);
    const undone = ctx.drafts.latestExecuted("expenses");
    const message =
      deleted === ids.length
        ? "اتلغى آخر تسجيل"
        : `اتلغى ${deleted} من ${ids.length} بس`;
    if (undone && deleted === ids.length) {
      ctx.drafts.settle(undone.id, "cancelled", {
        message: `${undone.message ?? undone.title} (اتلغى)`,
      });
      await forgetCallWrite(ctx, undone.id);
    }
    ctx.drafts.settle(draft.id, "executed", { message });
    await recordsChanged(ctx);
    return { ok: true, message };
  }
  if (draft.kind === "coach") {
    const message = await executeCoachDraft(draft, ctx);
    ctx.drafts.settle(draft.id, "executed", { message });
    await recordsChanged(ctx);
    return { ok: true, message };
  }
  const action = draft.payload as ActionDraftPayload;
  // Budgets and wallets are written by their own screens' procedures (ownership, limits, the ledger lock, a credit
  // card's position), never by the runtime's copy of that logic; the runtime's pending row is then closed.
  const direct = await runAppAction(action.actionName, action.payload as Record<string, unknown>, ctx);
  if (direct) {
    await dropRuntimeAction(draft, ctx).catch(() => undefined);
    ctx.drafts.settle(draft.id, "executed", { message: direct });
    await recordsChanged(ctx);
    return { ok: true, message: direct };
  }
  const { actionId } = action;
  const runtime = {
    userId: ctx.identity.userId,
    userType: ctx.identity.userType,
    userPlan: ctx.identity.plan,
  };
  const result = await confirmAction(
    runtime,
    actionId,
    {},
    { suggestFollowUp: false },
  );
  const message = result.message || draft.title;
  ctx.drafts.settle(draft.id, "executed", { message });
  await recordsChanged(ctx);
  return { ok: true, message };
}

/**
 * An expense saved by the call is kept in the AI action memory like one saved from the chat (`expense.create` with its
 * ids), so «الغي آخر حاجة» in the chat can undo it too. Nothing said is stored: the summary is the receipt line.
 */
async function rememberCallWrite(ctx: ToolContext, draftId: string, expenseIds: number[], summary: string): Promise<void> {
  if (!expenseIds.length) return;
  await rememberCallAction(ctx, "expense.create", summary, { expenseIds, draftId });
}

/** The call undid its own write: its action memory is marked undone, so the chat does not try to undo it again. */
async function forgetCallWrite(ctx: ToolContext, draftId: string): Promise<void> {
  await db
    .update(aiActionMemory)
    .set({ status: "undone" })
    .where(
      and(
        eq(aiActionMemory.userId, ctx.identity.userId),
        eq(aiActionMemory.userType, ctx.identity.userType),
        eq(aiActionMemory.actionName, "expense.create"),
        sql`JSON_UNQUOTE(JSON_EXTRACT(${aiActionMemory.payload}, '$.draftId')) = ${draftId}`,
        sql`JSON_UNQUOTE(JSON_EXTRACT(${aiActionMemory.payload}, '$.callId')) = ${ctx.identity.callId}`,
      ),
    )
    .catch(() => undefined);
}

/** Said with every executed write: earlier figures are out of date until read again. */
export const RECORDS_CHANGED_SAY =
  "السجل اتغير؛ لو محتاج رقم محدّث هاته تاني بـ money_query.";

/**
 * The call's own write changed the records: every figure read before is marked out of date, and the ledger
 * generation it moved to is taken as seen, so the next read does not report it as someone else's change.
 */
export async function recordsChanged(ctx: ToolContext): Promise<void> {
  ctx.ledger.markRecordsChanged();
  if (!ctx.records) return;
  ctx.records.seen = await getFinanceCacheGen(
    ctx.identity.userId,
    ctx.identity.userType,
  ).catch(() => ctx.records!.seen);
}

/** Runs a draft that passed the gate, turning any failure into a settled, honest outcome. */
export async function executeDraft(
  draft: Draft,
  ctx: ToolContext,
): Promise<{ ok: boolean; message: string; unknown?: boolean }> {
  try {
    if (ctx.beforeWrite && !(await ctx.beforeWrite(draft.id))) {
      // A previous owner may already have committed it. Never turn an unknown outcome into permission to retry.
      const message =
        "التسجيل ده اتأكد قبل كده أو الاتصال اتغير. راجع نتيجته في التطبيق قبل ما تعيده.";
      ctx.drafts.settle(draft.id, "failed", { message });
      return { ok: false, message };
    }
    ctx.signal.throwIfAborted();
    return await execute(draft, ctx);
  } catch (error) {
    // The database stopped answering part way: it may still write, so this is neither "done" nor "failed".
    const unknown = isDatabaseBusy(error);
    const message = unknown ? "مش متأكد إنه اتحفظ. بص على سجلك قبل ما تعيده." : "ماتمش";
    ctx.drafts.settle(draft.id, "failed", { message });
    return { ok: false, message, ...(unknown ? { unknown } : {}) };
  }
}

/**
 * The draft a confirm or cancel names. An id the call never made («11» where the draft was «dr_…»: the live model
 * mangles ids now and then) means the waiting draft: the gate only ever lets the latest pending draft through, and
 * only after the user's own yes to its read-back, so the id adds no consent of its own.
 */
function draftIdFrom(args: Record<string, unknown>, ctx: ToolContext): string {
  const given = str(args.draft_id, 40);
  if (given && ctx.drafts.get(given)) return given;
  return ctx.drafts.latestPending()?.id ?? given ?? "";
}

async function confirm(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolRunOutcome> {
  const id = draftIdFrom(args, ctx);
  let gate = ctx.drafts.gate(id, false);
  // In a live voice call, the user's "yes" may be transcribed a moment after the model heard it.
  // On text channels (chat/WhatsApp), the user's message is already complete — never sleep 1.2s.
  if (!gate.ok && gate.reason === "no_yes" && !isTextChannel(ctx)) {
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    gate = ctx.drafts.gate(id, false);
  }
  if (!gate.ok) {
    if (gate.reason === "expired") {
      const expiredDraft = ctx.drafts.get(id);
      if (expiredDraft) {
        await dropRuntimeAction(expiredDraft, ctx);
      }
    }
    return {
      response: {
        ok: false,
        reason: gate.reason,
        say: refusalAdvice(gate.reason),
      },
    };
  }
  // The gate claimed the draft. Stopped before the write starts, it is released untouched; after this line the write
  // has started and only its own result says what happened.
  if (ctx.signal.aborted) {
    ctx.drafts.release(gate.draft.id);
    return {
      response: {
        ok: false,
        error: "stopped",
        say: "ماتنفذش حاجة. اسأل المستخدم لو لسه عايزها.",
      },
    };
  }
  const result = await executeDraft(gate.draft, ctx);
  const draft = ctx.drafts.get(id)!;
  return {
    response: result.ok
      ? {
          ok: true,
          done: result.message,
          records_changed: RECORDS_CHANGED_SAY,
          say: "قول إن ده اتعمل بجملة قصيرة.",
        }
      : result.unknown
        ? {
            ok: false,
            error: "unknown_outcome",
            say: "قول إنك مش متأكد إنه اتحفظ، وإنه يبص على سجله قبل ما يعيده. متقولش إنه ماتسجلش.",
          }
        : {
            ok: false,
            error: "write_failed",
            say: "قول بوضوح إنه ماتسجلش، واعرض تحاول تاني.",
          },
    card: ctx.drafts.card(draft),
  };
}

async function cancel(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolRunOutcome> {
  if (ctx.pendingClarification) ctx.pendingClarification.current = null;
  const id = draftIdFrom(args, ctx);
  const draft = ctx.drafts.get(id);
  if (!draft || draft.status !== "pending")
    return { response: { ok: false, error: "no_pending_draft" } };
  ctx.drafts.settle(id, "cancelled");
  await dropRuntimeAction(draft, ctx);
  return {
    response: { ok: true, say: "قول إنك لغيتها." },
    card: ctx.drafts.card(draft),
  };
}

/** A dropped action draft also drops its pending action in the runtime, so it cannot be confirmed from elsewhere. */
export async function dropRuntimeAction(
  draft: Draft,
  ctx: Pick<ToolContext, "identity">,
): Promise<void> {
  if (draft.kind !== "action") return;
  const { actionId } = draft.payload as ActionDraftPayload;
  if (!actionId) return;
  const runtime = {
    userId: ctx.identity.userId,
    userType: ctx.identity.userType,
    userPlan: ctx.identity.plan,
  };
  await cancelAction(runtime, actionId).catch(() => undefined);
}

// ─── Declarations ──────────────────────────────────────────────────

export const recordDraftTool: VoiceTool = {
  declaration: {
    name: "record_draft",
    description:
      "Prepare money the user says was spent or received (already happened). Pass their exact words and the amounts " +
      "you understood. Returns a draft to read back and confirm, a question to ask, or amounts to double-check.",
    parameters: {
      type: "object",
      properties: {
        words: {
          type: "string",
          description: "The user's own words, verbatim; when they corrected an amount in the same breath, the words as corrected (\"دفعت خمسة وسبعين دوا\")",
        },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              amount: { type: "number" },
              what: { type: "string" },
            },
            required: ["amount"],
          },
        },
        clarification_id: {
          type: "number",
          description:
            "Answering a waiting entry from money_query pending: its id (words = their answer)",
        },
        scope: {
          type: "string",
          enum: ["personal", "business"],
          description:
            "Ledger to record in",
        },
      },
      required: ["words"],
    },
  },
  run: recordDraft,
};

/** Unified change_draft: goals, budgets, wallets, recategorize, undo, commitments, plans, steps & reminders. */
export const changeDraftCoachTool: VoiceTool = {
  declaration: {
    name: "change_draft",
    description:
      "Draft only; read back then confirm. Money from user/facts; *_id from a read (budget_update may use category). " +
      "commitment_add: title, kind, direction, amount, recurrence (once for one date), start_day.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "goal_create",
            "goal_update",
            "budget_create",
            "wallet_create",
            "wallet_update",
            "recategorize",
            "undo_last",
            ...COACH_ACTIONS,
          ],
        },
        words: {
          type: "string",
          description: "User's request words",
        },
        fields: COACH_FIELDS_SCHEMA,
      },
      required: ["action"],
    },
  },
  run: changeDraft,
};

export const confirmTool: VoiceTool = {
  declaration: {
    name: "confirm",
    description:
      "Execute the latest draft after the user clearly said yes to it. Say it is done only if this returns ok.",
    parameters: {
      type: "object",
      properties: { draft_id: { type: "string" } },
      required: ["draft_id"],
    },
  },
  run: confirm,
};

export const cancelTool: VoiceTool = {
  declaration: {
    name: "cancel",
    description: "Drop a draft the user does not want.",
    parameters: {
      type: "object",
      properties: { draft_id: { type: "string" } },
      required: ["draft_id"],
    },
  },
  run: cancel,
};
