/**
 * Save, show or ask.
 *
 * There is no confidence number here. An event is clean when every check of the guard
 * passed and the model raised no doubt; a clean event of a familiar kind and an ordinary
 * size is saved, with what was saved said out loud and an undo. A supported proposal can
 * be shown for review. Conflicting financial evidence needs a fresh statement before it
 * can become a proposal.
 *
 * The rules are settings (`understanding_*`), so what counts as "ordinary" is tuned from
 * measurements, not from a deploy.
 *
 * Why: docs/decisions/0052-understanding-engine.md.
 */
import type { AskAbout, IgnoredReason } from "./contract";
import type { EventFlag, GuardedEvent, GuardedReading, ReplyFlag } from "./guard";
import { trapsOf } from "./traps";

export const RECORDING_POLICY_VERSION = "4";

export type Outcome = "save" | "show" | "ask";

export interface PolicySettings {
  /** False sends every reading to the person first (a launch safety switch). */
  autoSave: boolean;
  /** At or above this amount, a category the user has never saved before is shown first. */
  reviewAmount: number;
  /** More events than this in one sentence are shown first. */
  autoMaxEvents: number;
  /** True shows an event dated on another day before saving it. */
  reviewDated: boolean;
}

export const DEFAULT_POLICY: PolicySettings = {
  autoSave: true,
  reviewAmount: 5000,
  autoMaxEvents: 6,
  reviewDated: true,
};

export interface PolicyFacts {
  /** Has this user saved this category and subcategory before? */
  isFamiliar: (category: string, sub: string) => boolean;
  /** Is this name one of the user's own people? */
  isKnownPerson: (name: string) => boolean;
  /** Could this name be one of the user's people written in the other script? Absent: never. */
  resemblesKnownPerson?: (name: string) => boolean;
}

/** What the policy knows about how the sentence reached it. */
export interface SentenceFacts {
  /** Transcribed speech: a name in it may have been misheard. */
  spoken?: boolean;
  /** The sentence itself, for wording that stands outside the words an event quotes. */
  text?: string;
}

export interface EventVerdict {
  /** Why this event is shown instead of saved; empty when it may be saved on its own. */
  reasons: string[];
}

export interface Verdict {
  outcome: Outcome;
  /** The question, when the outcome is `ask`. */
  question?: string;
  askAbout?: AskAbout;
  /** Replaces the original sentence when answered, including on another channel. */
  restateSentence?: true;
  /** Parallel to the reading's events. */
  events: EventVerdict[];
  /** Reasons that belong to the whole reading. */
  reasons: string[];
}

/** What to say when a sentence held no finished event, by why its clauses were set aside. */
const NOTHING_TO_RECORD: Record<IgnoredReason | "empty", string> = {
  negated: "اللي قلته ماحصلش فعلاً، فما سجلناش حاجة. لو فيه عملية تمت اكتبها بمبلغها.",
  planned: "دي حاجة لسه هتحصل، فما سجلناهاش. سجّلها لما تدفع فعلاً.",
  question: "ده سؤال مش عملية. اسأل في الشات وهنجاوبك.",
  chatter: "مش لاقيين عملية في الكلام ده. اكتب دفعت إيه وبكام.",
  instruction: "مش لاقيين عملية نسجّلها. اكتب دفعت إيه وبكام.",
  already_counted: "مش لاقيين عملية جديدة في الكلام ده.",
  empty: "مش لاقيين عملية في الكلام ده. اكتب دفعت إيه وبكام.",
};

function eventReasons(event: GuardedEvent, facts: PolicyFacts, settings: PolicySettings, sentence: SentenceFacts, alone: boolean): string[] {
  const reasons: string[] = [...event.flags, ...trapsOf(event, (alone && sentence.text) || event.quote)];
  if (event.amount >= settings.reviewAmount && !facts.isFamiliar(event.category, event.sub)) {
    reasons.push("large_first_time");
  }
  if (event.date && settings.reviewDated) reasons.push("dated");
  // Money lent or sent to someone is saved under that person. A typed name is the user's own spelling and saves with
  // the person added (asking first only lost the loan when the user moved on, and «نعم» added the same name anyway).
  // It is shown first when nobody is named, when the name was heard rather than typed, and when it may be one of the
  // user's people written in the other script, where saving would add that person twice. One reason for all three:
  // the installed apps label it «مين الشخص؟».
  if (event.kind === "loan" || event.kind === "personal_transfer") {
    const person = event.person?.trim();
    const unsure = !person ||
      (!facts.isKnownPerson(person) && (Boolean(sentence.spoken) || Boolean(facts.resemblesKnownPerson?.(person))));
    if (unsure) reasons.push("person_needed");
  }
  return reasons;
}

const INCOMPLETE_GROUP = new Set<ReplyFlag>([
  "total_mismatch", "total_incomplete", "events_dropped", "action_unaccounted", "number_unaccounted",
  "number_role_unverified", "ignored_quote_unverified", "overlapping_events",
]);
const AMOUNT_CONFLICT = new Set<EventFlag>([
  "amount_not_in_text", "amount_outside_quote", "amount_has_non_money_role",
  "amount_out_of_range", "derivation_unverified", "superseded_amount",
]);
const NOT_A_TRANSACTION = new Set<EventFlag>([
  "local_negation_disagrees", "reported_quote", "non_transaction_evidence", "quote_not_in_text",
]);

const RESTATEMENT_REASONS = new Set<string>([
  ...INCOMPLETE_GROUP, ...AMOUNT_CONFLICT, ...NOT_A_TRANSACTION,
  "personal_share_missing", "duplicate_event", "flow_impossible", "nature_conflicts_with_evidence",
  "kind_category_mismatch", "date_invalid", "date_unverified", "person_unverified",
  "model_doubt:flow", "model_doubt:kind", "model_doubt:date", "model_doubt:amount", "model_doubt:split",
]);

/** Previously stored drafts use the same no-confirm boundary as today's readings. */
export function needsRecordingRestatement(reasons: readonly string[]): boolean {
  return reasons.some(reason => RESTATEMENT_REASONS.has(reason));
}

function requiredRestatement(reading: GuardedReading): { question: string; askAbout?: AskAbout } | undefined {
  const flags = new Set(reading.events.flatMap((event) => event.flags));
  if (reading.flags.includes("total_mismatch") || reading.flags.includes("total_incomplete") ||
      reading.flags.includes("overlapping_events") || flags.has("duplicate_event")) {
    return { question: "المبالغ أو البنود مش راكبة مع بعض. اكتب العملية كاملة من جديد، وكل بند ومبلغه الفعلي.", askAbout: "amount" };
  }
  if ([...NOT_A_TRANSACTION].some(flag => flags.has(flag))) {
    return { question: "مش واضح إن دي عملية حصلت ليك. لو فيه حركة تمت، اكتب العملية كاملة والغرض والمبلغ." };
  }
  if (flags.has("personal_share_missing")) {
    return { question: "اكتب العملية كاملة بالمبلغ اللي دفعته من حصتك.", askAbout: "amount" };
  }
  if (flags.has("flow_impossible") || flags.has("nature_conflicts_with_evidence") ||
      flags.has("kind_category_mismatch") || flags.has("model_doubt:flow") || flags.has("model_doubt:kind")) {
    return { question: "اكتب العملية كاملة، وهل الفلوس خرجت منك ولا دخلت لك، وإيه السبب؟", askAbout: "flow" };
  }
  if (flags.has("date_invalid") || flags.has("date_unverified") || flags.has("model_doubt:date")) {
    return { question: "تاريخ العملية مش واضح. اكتب العملية كاملة باليوم والمبلغ." };
  }
  if (flags.has("person_unverified")) {
    return { question: "اسم الشخص مش واضح. اكتب العملية كاملة واسم الشخص لو هو طرف فيها.", askAbout: "person" };
  }
  if ([...AMOUNT_CONFLICT].some(flag => flags.has(flag)) ||
      reading.events.some(event => event.amount > 0 && event.doubt === "amount")) {
    return { question: "مبلغ العملية مش واضح. اكتب العملية كاملة بالمبلغ اللي اتدفع فعلاً.", askAbout: "amount" };
  }
  if (reading.flags.some(flag => INCOMPLETE_GROUP.has(flag)) || flags.has("model_doubt:split")) {
    return { question: "في جزء من الكلام أو رقم لسه مش واضح. اكتب العملية كاملة، وكل بند ومبلغه.", askAbout: "amount" };
  }
}

export function decide(
  reading: GuardedReading,
  facts: PolicyFacts,
  settings: PolicySettings = DEFAULT_POLICY,
  sentence: SentenceFacts = {},
): Verdict {
  const saveable = reading.events.filter((event) => event.amount > 0);
  const events = reading.events.map((event) => ({ reasons: eventReasons(event, facts, settings, sentence, reading.events.length === 1) }));
  const restatement = requiredRestatement(reading);
  if (restatement) {
    return {
      outcome: "ask", ...restatement, restateSentence: true, events,
      reasons: [...new Set(["financial_evidence_required", ...reading.flags, ...reading.events.flatMap(event => event.flags)])],
    };
  }

  // Nothing to record: say why, or pass on the model's one question.
  if (saveable.length === 0) {
    const missingAmount = reading.events.find((event) => !(event.amount > 0));
    if (reading.ask) {
      return { outcome: "ask", question: reading.ask, askAbout: reading.askAbout, events, reasons: ["model_asked"] };
    }
    if (missingAmount) {
      const what = missingAmount.what || missingAmount.quote;
      return {
        outcome: "ask",
        question: what ? `«${what}» كان بكام؟` : "المبلغ كان كام؟",
        askAbout: "amount",
        events,
        reasons: ["amount_missing"],
      };
    }
    const why = reading.ignored[0]?.why ?? "empty";
    return { outcome: "ask", question: NOTHING_TO_RECORD[why], askAbout: "none", restateSentence: true, events, reasons: [`nothing:${why}`] };
  }

  const reasons: string[] = [...reading.flags];
  if (reading.events.some((event) => !(event.amount > 0))) reasons.push("amount_missing");
  if (reading.ask) reasons.push("model_asked");
  if (reading.events.length > settings.autoMaxEvents) reasons.push("many_events");
  if (!settings.autoSave) reasons.push("auto_save_off");

  const clean = reasons.length === 0 && events.every((event) => event.reasons.length === 0);
  return { outcome: clean ? "save" : "show", events, reasons };
}
