/**
 * amend_receipt: the chat's and WhatsApp's correction of an entry it already saved. Text channels save a clear
 * recording at once (the owner's auto-save), so «لا الأوبر كان 120 مش 140» or «امسح الهدوم دي» is about an entry that
 * exists: it is changed or deleted through the app's own procedures (`expense.update`, `expense.delete`, their rollups
 * and checks), never recorded a second time. Only entries this conversation saved can be reached here; older ones are
 * edited from their details in the app. What the user named must be one of them: a name or an old amount that matches
 * none changes nothing. A corrected amount must be one the user said, and a deletion shows a card with an undo.
 */
import { comparableArabic } from "../../lib/category-registry";
import type { Draft } from "../voice/brain/drafts";
import { recordsChanged } from "../voice/brain/tools/record";
import { num, str, type ToolContext, type VoiceTool } from "../voice/brain/tools/types";
import type { ExploreOutcome } from "./explore-entries";

/** One line of a receipt this conversation saved, with the entry it wrote. */
interface SavedLine {
  draft: Draft;
  index: number;
  expenseId: number;
  label: string;
  amount: number;
  /** Every word that names it: its line, the user's word, its category. */
  words: string;
}

type PayloadItem = { amount?: number; description?: string; subCategory?: string; category?: string; date?: string };

function itemsOf(draft: Draft): PayloadItem[] {
  return ((draft.payload as { items?: PayloadItem[] } | undefined)?.items ?? []) as PayloadItem[];
}

/** Without «ال» and spelling variants, so «الاوبر» finds «أوبر/كريم». */
function plainWords(text: string): string[] {
  return comparableArabic(text)
    .split(/[\s/،,.()]+/)
    .map((word) => word.replace(/^(?:وال|بال|لل|ال)/, ""))
    .filter((word) => word.length >= 2);
}

function savedLines(ctx: ToolContext): SavedLine[] {
  return ctx.drafts
    .snapshot()
    .drafts.filter((draft) => draft.kind === "expenses" && draft.status === "executed" && draft.resultIds?.length)
    .reverse()
    .flatMap((draft) =>
      draft.lines.flatMap((line, index): SavedLine[] => {
        const expenseId = draft.resultIds?.[index];
        if (expenseId === undefined || line.amount === undefined) return [];
        const item = itemsOf(draft)[index] ?? {};
        const words = [line.label, line.detail, item.description, item.subCategory, item.category].filter(Boolean).join(" ");
        return [{ draft, index, expenseId, label: line.label, amount: line.amount, words }];
      }),
    );
}

/** Words that point without naming: «امسح اللي سجلته امبارح دي». */
const POINTING = new Set(
  plainWords(
    "اللي دي ده دا دول تاني تانية من في على عن مع بتاع بتاعة بتاعت النهارده امبارح أول آخر أخير أخيرة سجلتها سجلته سجلت اتسجلت حاجة عملية مصروف جنيه " +
      "the this that it my last one just entry expense transaction added saved recorded entered today yesterday",
  ),
);

/** One word names the line when they are the same word, or one is the start of the other («قهوة», «القهوه»). */
function names(line: SavedLine, wanted: string[]): boolean {
  const has = plainWords(line.words);
  return wanted.some((word) => has.some((own) => own === word || (Math.min(own.length, word.length) >= 3 && (own.startsWith(word) || word.startsWith(own)))));
}

/**
 * The line the user means: by the ref the save gave, their word for it and the amount it had. Each of these that is
 * given must fit the same line: with a name or an amount no line has, the entry they mean was not saved here, and when
 * the ref is one line and the words another, the user is asked. Only when they named nothing is the one saved line
 * taken as the one meant.
 */
function pick(
  args: Record<string, unknown>,
  ctx: ToolContext,
): { line: SavedLine } | { choices: SavedLine[] } | { none: true } | { elsewhere: SavedLine[] } {
  const lines = savedLines(ctx);
  if (!lines.length) return { none: true };
  const ref = str(args.ref, 12);
  const fact = ref ? ctx.ledger.byRef(ref.toLowerCase()) : undefined;
  const referred = fact && lines.find((line) => fact.id === `${line.draft.id}_${line.index}`);
  const what = str(args.what, 60);
  const was = num(args.from_amount);
  const wanted = what ? plainWords(what).filter((word) => !POINTING.has(word)) : [];
  let fits = lines;
  if (wanted.length) fits = fits.filter((line) => names(line, wanted));
  if (was !== undefined) fits = fits.filter((line) => Math.abs(line.amount - was) < 0.5);
  if (!fits.length) return { elsewhere: lines.slice(0, 6) };
  if (referred) return fits.includes(referred) ? { line: referred } : { choices: [referred, ...fits].slice(0, 6) };
  const named = wanted.length > 0 || was !== undefined;
  // A ref or words that point at nothing known name nothing: the user is asked which one.
  if (fits.length === 1 && (named || (!ref && !what))) return { line: fits[0] };
  return { choices: fits.slice(0, 6) };
}

/** The receipt's line N follows its entry: a deleted entry leaves the draft, a corrected one keeps its new amount. */
function settleLine(line: SavedLine, change: { amount?: number; deleted?: boolean }, ctx: ToolContext): void {
  const { draft, index } = line;
  const items = itemsOf(draft);
  if (change.deleted) {
    // Refs name a line by its place: the deleted line's names nothing now, and the lines after it move up.
    for (const fact of ctx.ledger.all()) {
      const place = fact.id.startsWith(`${draft.id}_`) ? Number(fact.id.slice(draft.id.length + 1)) : NaN;
      if (place === index) fact.id = `${draft.id}_deleted`;
      else if (place > index) fact.id = `${draft.id}_${place - 1}`;
    }
    draft.lines.splice(index, 1);
    draft.resultIds?.splice(index, 1);
    items.splice(index, 1);
    if (!draft.lines.length) draft.status = "cancelled";
  } else if (change.amount !== undefined) {
    draft.lines[index] = { ...draft.lines[index], amount: change.amount };
    if (items[index]) items[index].amount = change.amount;
  }
  if (draft.total !== undefined) draft.total = draft.lines.reduce((sum, entry) => sum + (entry.amount ?? 0), 0);
}

/** What a deletion shows: the entry it removed, with an undo as long as a receipt's. */
const REMOVED_KEPT = 10;

async function run(args: Record<string, unknown>, ctx: ToolContext): Promise<ExploreOutcome> {
  const op = args.op === "delete" ? "delete" : "change";
  const found = pick(args, ctx);
  if ("none" in found) {
    return {
      response: {
        ok: false,
        error: "nothing_saved_here",
        say: "مفيش حاجة اتسجلت في المحادثة دي تتعدل. العمليات القديمة بتتعدل أو تتمسح من تفاصيلها في التطبيق؛ قول كده في سطر.",
      },
    };
  }
  if ("elsewhere" in found) {
    return {
      response: {
        ok: false,
        error: "not_saved_here",
        saved_here: found.elsewhere.map((line) => ({ what: line.label, amount: line.amount })),
        say:
          "اللي المستخدم بيقول عليه مش من اللي اتسجل في المحادثة دي (saved_here)، ومفيش حاجة اتغيرت. قول كده في سطر: لو قصده " +
          "واحدة من دول اسأله، ولما يأكد نادي تاني بالـwhat زي ما هو مكتوب في saved_here، ولو عملية أقدم فهي بتتعدل أو " +
          "تتمسح من تفاصيلها في التطبيق.",
      },
    };
  }
  if ("choices" in found) {
    return {
      response: {
        ok: false,
        error: "which_one",
        choices: found.choices.map((line) => ({ what: line.label, amount: line.amount })),
        say: "مش واضح أنهي سطر. اسأله سؤال واحد قصير باسم السطر (من غير ما تعدّل حاجة)، ولما يرد نادي تاني بالـwhat زي ما هو في choices.",
      },
    };
  }
  const { line } = found;
  const identity = ctx.identity;

  if (op === "delete") {
    const { deleted, rows } = await ctx.app.deleteExpenses(identity, [line.expenseId]);
    if (!deleted) return { response: { ok: false, error: "delete_failed", say: "المسح ماتمش. قول كده بوضوح." } };
    settleLine(line, { deleted: true }, ctx);
    ctx.amended?.push({ expenseId: line.expenseId, deleted: true });
    await recordsChanged(ctx);
    const at = ctx.now().getTime();
    const row = rows?.find((entry) => entry.id === line.expenseId);
    if (row && ctx.removed) {
      ctx.removed.push({ expenseId: line.expenseId, at, label: line.label, amount: line.amount, row });
      ctx.removed.splice(0, Math.max(0, ctx.removed.length - REMOVED_KEPT));
    }
    return {
      response: {
        ok: true,
        deleted: true,
        what: line.label,
        say: `اتمسح. قول في سطر قصير إن ${line.label} اتمسح${row ? "، والتراجع في الكارت تحت" : ""}، ومتسجلش حاجة تانية.`,
      },
      ...(row
        ? {
            block: {
              kind: "receipt" as const,
              title: "اتمسح",
              deleted: true,
              items: [{ label: line.label, amount: line.amount }],
              expenseIds: [line.expenseId],
              undoUntil: new Date(at + Math.max(1, ctx.undoMinutes ?? 10) * 60_000).toISOString(),
            },
          }
        : {}),
    };
  }

  const amount = num(args.amount);
  const date = str(args.date, 10);
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined;
  if (amount === undefined && !day) {
    return { response: { ok: false, error: "nothing_to_change", say: "محتاج الرقم الجديد أو اليوم الجديد زي ما المستخدم قاله." } };
  }
  if (amount !== undefined && (!(amount > 0) || !ctx.ledger.heardFromUser(amount))) {
    return {
      response: {
        ok: false,
        error: "amount_not_said",
        say: "المبلغ الجديد لازم يكون الرقم اللي المستخدم كتبه بالظبط. ابعته زي ما قاله، أو اسأله عنه.",
      },
    };
  }
  if (amount !== undefined && Math.abs(amount - line.amount) < 0.5 && !day) {
    return { response: { ok: true, unchanged: true, what: line.label, say: "ده نفس المبلغ اللي متسجل. قول كده في سطر." } };
  }
  await ctx.app.updateExpense(identity, line.expenseId, { ...(amount !== undefined ? { amount } : {}), ...(day ? { date: day } : {}) });
  const before = line.amount;
  settleLine(line, amount !== undefined ? { amount } : {}, ctx);
  ctx.amended?.push({ expenseId: line.expenseId, ...(amount !== undefined ? { amount } : {}) });
  await recordsChanged(ctx);
  ctx.ledger.nextBatch();
  const now = amount !== undefined ? ctx.ledger.add({ id: `${line.draft.id}_${line.index}`, label: line.label, value: amount, source: "draft", exact: true }) : null;
  const was = amount !== undefined ? ctx.ledger.add({ id: `${line.draft.id}_${line.index}_was`, label: `${line.label} (قبل التعديل)`, value: before, source: "draft", exact: true }) : null;
  return {
    response: {
      ok: true,
      changed: true,
      what: line.label,
      ...(now ? { ref: now.ref } : {}),
      ...(was ? { was_ref: was.ref } : {}),
      ...(day ? { date: day } : {}),
      say: now
        ? `اتعدل. قول في سطر قصير: «اتعدل: ${line.label} {{${now.ref}}} بدل {{${was!.ref}}}.» ومتسجلش حاجة تانية.`
        : `اتعدل اليوم لـ ${day}. قول كده في سطر قصير.`,
    },
  };
}

export const amendReceiptTool: VoiceTool = {
  declaration: {
    name: "amend_receipt",
    description: "Fix or delete an entry this chat saved («لا كان 120 مش 140», «امسحها»). A correction is never record_draft again.",
    parameters: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["change", "delete"] },
        ref: { type: "string", description: "Saved item's ref" },
        what: { type: "string", description: "Item in the user's words" },
        from_amount: { type: "number", description: "Amount before" },
        amount: { type: "number", description: "New amount as the user wrote it" },
        date: { type: "string", description: "New day YYYY-MM-DD" },
      },
      required: ["op"],
    },
  },
  run,
};
