/**
 * The next questions as WhatsApp reply buttons. The app shows them whole under the answer; a WhatsApp button holds
 * twenty characters, so it shows the question's short form and carries the question itself, which a tap sends as if
 * the person had written it.
 */
import type { AgentBlock } from "../../../../contracts/agent-blocks";
import type { AppLanguage } from "../../../../contracts/app-language";
import { starterById } from "../starters/catalog";
import type { StarterContext } from "../starters/context";
import { matchStarter } from "../starters/pick";

export interface ReplyButton {
  id: string;
  title: string;
}

const SAY = "say:";
/** Meta's limit on a title, and the inbound row's on the words a tap brings back. */
const TITLE_CHARS = 20;
const ID_CHARS = 200;
const MAX_BUTTONS = 3;

/** One button a question; one that has no short form and does not fit is left out. */
export function questionButtons(questions: string[], ctx: StarterContext, language: AppLanguage): ReplyButton[] {
  return questions
    .flatMap((question) => {
      const starter = matchStarter(question, ctx);
      const title = (starter && starterById(starter.id)?.short(ctx, language)) || question;
      const id = `${SAY}${question}`;
      return title.length <= TITLE_CHARS && id.length <= ID_CHARS ? [{ id, title }] : [];
    })
    .slice(0, MAX_BUTTONS);
}

/** The questions an answer suggests, from its blocks. */
export function suggestedIn(blocks: AgentBlock[]): string[] {
  return blocks.flatMap((block) => (block.kind === "quick_replies" ? block.replies : []));
}

/** The words a tapped question button stands for, or null for the other buttons (confirm, cancel, undo). */
export function wordsOfButton(payload: string | null): string | null {
  return payload?.startsWith(SAY) ? payload.slice(SAY.length).trim() || null : null;
}
