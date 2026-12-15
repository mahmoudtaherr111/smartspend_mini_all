/**
 * How the assistant speaks, measured on the words of each reply: the habits that make a call sound scripted or
 * foreign to an Egyptian listener. The evaluation's pass rate says whether the call did the right thing; this says
 * whether it sounded like a person from Cairo while doing it.
 *
 *   npx tsx scripts/voice-eval/style.ts <eval run folder> [<another> ...]
 *
 * The runner adds the same figures to each run's summary. Every rule is a plain pattern over the transcript, so a
 * rate is a count anyone can check by reading the replies; it is a guide for tuning, not a grade of meaning.
 */
import { readdirSync, readFileSync } from "fs";
import { join } from "path";

/** A waiting line the reply opens with («هبص بصه…», «خليني أشوف…»), said before the answer. */
const FILLER_OPENING =
  /^\s*(?:(?:تمام|طيب|أوكي|حاضر)[،,]?\s*)?(?:(?:ه|ب|بـ)(?:بص|ابص|أبص|شوف|اشوف|أشوف|حسب|احسب|أحسب|راجع|اراجع|أراجع|جيب|اجيب|أجيب|دور|ادور|أدور|طلع|اطلع|أطلع|سجل|أسجل|اسجل|أكد|اكد|أأكد)\S*|(?:خليني|خلّيني|ثانية|ثواني|لحظة|لحظات|استنى|استني|معلش استنى)|عشان\s+(?:أ|ا)?(?:عرف|حسب|سجل|شوف)\S*[^.؟!]{0,40}(?:ثانية|ثواني|هشوف|هبص|هحسب|محتاج))/u;

/** Words of Modern Standard Arabic or of a call-centre script that an Egyptian friend would not say. */
const FORMAL = [
  "كلي آذان صاغية",
  "كلي اذان صاغية",
  "بكل سرور",
  "يسعدني",
  "يسعدنى",
  "عزيزي",
  "عزيزتي",
  "بالطبع",
  "بناءً على",
  "بناء على",
  "تم تسجيل",
  "تم حفظ",
  "تم إضافة",
  "تم اضافة",
  "هل تحب",
  "هل تحبي",
  "هل تريد",
  "هل تريدي",
  "هل ترغب",
  "يليه",
  "حالياً",
  "سوف",
  "لديك",
  "لديكي",
  "الخاص بك",
  "الخاصة بك",
  "يمكنك",
  "يمكنني",
  "أستطيع",
  "لقد ",
  "ليس لديك",
  "هذا ",
  "هذه ",
  "ذلك",
  "الذي",
  "التي",
  "إذا كنت",
  "كيف يمكنني",
  "مساعدتك",
  "لا تتردد",
  "لا تترددي",
  // Numbers in their written form, never said that way in Cairo («ستمية», «تلاتة»).
  "مائة",
  "مائتين",
  "ثلاث",
  "ثمان",
] as const;

/** An internal name or English reasoning said aloud. */
const LEAK = /\b(?:money_query|record_draft|change_draft|calculate|analyze|app_help|memory|market|confirm|cancel)\b|[A-Za-z]{3,}(?:\s+[A-Za-z]{2,}){2,}/u;

/** Two sentences glued without a space: a waiting line and the answer, or a cut-off first word, joined in the captions. */
const GLUED = /[.؟!،][^\s.؟!،\d]/u;

/** The first words of a reply cut off before the sentence: a short fragment ending in a stop («دلوقتي.تمام»). */
const CHOPPED = /^\s*\S{1,12}(?:\s\S{1,12})?[.،]\S/u;

export interface ReplyStyle {
  filler: boolean;
  formal: string[];
  glued: boolean;
  chopped: boolean;
  leak: boolean;
  piasters: boolean;
  words: number;
}

export function styleOf(reply: string): ReplyStyle {
  const text = reply.replace(/\s+/g, " ").trim();
  return {
    filler: FILLER_OPENING.test(text),
    formal: FORMAL.filter((marker) => text.includes(marker)),
    glued: GLUED.test(text),
    chopped: CHOPPED.test(text),
    leak: LEAK.test(text),
    piasters: /قرش|قروش/u.test(text),
    words: text ? text.split(" ").length : 0,
  };
}

export interface StyleSummary {
  replies: number;
  fillerRate: number;
  formalRate: number;
  formalMarkers: Array<[string, number]>;
  gluedRate: number;
  choppedRate: number;
  leaks: number;
  piasterReplies: number;
  wordsP50: number | null;
  wordsP90: number | null;
}

export function summarizeStyle(replies: string[]): StyleSummary {
  const said = replies.map((reply) => reply.trim()).filter(Boolean);
  const styles = said.map(styleOf);
  const rate = (pick: (style: ReplyStyle) => boolean) =>
    styles.length ? styles.filter(pick).length / styles.length : 0;
  const markers = new Map<string, number>();
  for (const style of styles) for (const marker of style.formal) markers.set(marker, (markers.get(marker) ?? 0) + 1);
  const words = styles.map((style) => style.words).sort((a, b) => a - b);
  const at = (fraction: number) =>
    words.length ? words[Math.min(words.length - 1, Math.floor(fraction * words.length))] : null;
  return {
    replies: styles.length,
    fillerRate: rate((s) => s.filler),
    formalRate: rate((s) => s.formal.length > 0),
    formalMarkers: [...markers.entries()].sort((a, b) => b[1] - a[1]),
    gluedRate: rate((s) => s.glued),
    choppedRate: rate((s) => s.chopped),
    leaks: styles.filter((s) => s.leak).length,
    piasterReplies: styles.filter((s) => s.piasters).length,
    wordsP50: at(0.5),
    wordsP90: at(0.9),
  };
}

export function styleLine(summary: StyleSummary): string {
  const pct = (value: number) => `${Math.round(value * 100)}%`;
  return (
    `- Speech (${summary.replies} replies): waiting-line openings ${pct(summary.fillerRate)}, formal or scripted ` +
    `${pct(summary.formalRate)}${summary.formalMarkers.length ? ` (${summary.formalMarkers.slice(0, 6).map(([m, n]) => `«${m.trim()}»×${n}`).join(", ")})` : ""}, ` +
    `glued sentences ${pct(summary.gluedRate)}, cut-off starts ${pct(summary.choppedRate)}, leaks ${summary.leaks}, ` +
    `piasters ${summary.piasterReplies}, words p50/p90 ${summary.wordsP50 ?? "—"}/${summary.wordsP90 ?? "—"}`
  );
}

/** The replies of every trace in a run folder, by arm. */
export function repliesOf(dir: string): Map<string, string[]> {
  const byArm = new Map<string, string[]>();
  for (const file of readdirSync(dir).filter((name) => /^\d{3}-.*\.json$/.test(name))) {
    const run = JSON.parse(readFileSync(join(dir, file), "utf8")) as {
      arm?: { id?: string };
      trace?: { turns?: Array<{ assistant?: string; heard?: string }> };
    };
    const arm = run.arm?.id ?? "?";
    const list = byArm.get(arm) ?? [];
    for (const turn of run.trace?.turns ?? []) list.push(turn.heard ?? turn.assistant ?? "");
    byArm.set(arm, list);
  }
  return byArm;
}

if (process.argv[1] && /style\.ts$/.test(process.argv[1])) {
  const dirs = process.argv.slice(2);
  if (!dirs.length) {
    console.error("usage: npx tsx scripts/voice-eval/style.ts <eval run folder> [...]");
    process.exit(1);
  }
  const all = new Map<string, string[]>();
  for (const dir of dirs)
    for (const [arm, replies] of repliesOf(dir)) all.set(arm, [...(all.get(arm) ?? []), ...replies]);
  for (const [arm, replies] of all) console.log(`## ${arm}\n${styleLine(summarizeStyle(replies))}`);
}
