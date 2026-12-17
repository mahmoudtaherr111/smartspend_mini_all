/**
 * amend_receipt: the chat's and WhatsApp's correction of an entry it already saved. Text channels save a clear
 * recording at once (the owner's auto-save), so «لا الأوبر كان 120 مش 140» or «امسح الهدوم دي» is about an entry that
 * exists: it is changed or deleted through the app's own procedures (`expense.update`, `expense.delete`, their rollups
 * and checks), never recorded a second time. Only entries this conversation saved can be reached here; older ones are
 * edited from their details in the app. A corrected amount must be one the user said.
 */
import { comparableArabic } from "../../lib/category-registry";
import type { Draft } from "../voice/brain/drafts";
import { recordsChanged } from "../voice/brain/tools/record";
import { num, str, type ToolContext, type VoiceTool } from "../voice/brain/tools/types";
import type { ToolRunOutcome } from "../voice/gateway/call-session";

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

/** The line the user means: by the ref the save gave, else by their word for it and the amount it had. */
function pick(args: Record<string, unknown>, ctx: ToolContext): { line: SavedLine } | { choices: SavedLine[] } | { none: true } {
  const lines = savedLines(ctx);
  if (!lines.length) return { none: true };
  const ref = str(args.ref, 12);
  if (ref) {
    const fact = ctx.ledger.byRef(ref.toLowerCase());
    const found = fact && lines.find((line) => fact.id === `${line.draft.id}_${line.index}`);
    if (found) return { line: found };
  }
  let candidates = lines;
  const what = str(args.what, 60);
  if (what) {
    const wanted = plainWords(what);
    const byWord = candidates.filter((line) => {
      const has = plainWords(line.words).join(" ");
      return wanted.some((word) => has.includes(word));
    });
    if (byWord.length) candidates = byWord;
  }
  const was = num(args.from_amount);
  if (was !== undefined) {
    const byAmount = candidates.filter((line) => Math.abs(line.amount - was) < 0.5);
    if (byAmount.length) candidates = byAmount;
  }
  if (candidates.length === 1) return { line: candidates[0] };
  return { choices: candidates.slice(0, 6) };
}

/** The receipt's line N follows its entry: a deleted entry leaves the draft, a corrected one keeps its new amount. */
function settleLine(line: SavedLine, change: { amount?: number; deleted?: boolean }): void {
  const { draft, index } = line;
  const items = itemsOf(draft);
  if (change.deleted) {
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

async function run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolRunOutcome> {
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
  if ("choices" in found) {
    return {
      response: {
        ok: false,
        error: "which_one",
        choices: found.choices.map((line) => ({ what: line.label, amount: line.amount })),
        say: "مش واضح أنهي سطر. اسأله سؤال واحد قصير باسم السطر (من غير ما تعدّل حاجة).",
      },
    };
  }
  const { line } = found;
  const identity = ctx.identity;

  if (op === "delete") {
    const { deleted } = await ctx.app.deleteExpenses(identity, [line.expenseId]);
    if (!deleted) return { response: { ok: false, error: "delete_failed", say: "المسح ماتمش. قول كده بوضوح." } };
    settleLine(line, { deleted: true });
    ctx.amended?.push({ expenseId: line.expenseId, deleted: true });
    await recordsChanged(ctx);
    return {
      response: {
        ok: true,
        deleted: true,
        what: line.label,
        say: `اتمسح. قول في سطر قصير إن ${line.label} اتمسح، ومتسجلش حاجة تانية.`,
      },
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
  settleLine(line, amount !== undefined ? { amount } : {});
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
