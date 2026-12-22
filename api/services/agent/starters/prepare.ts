/**
 * A suggested question is answered by code, with no model step: instant, and never misspelled. The model takes over
 * from the person's next words, with the figures said here in its ledger.
 */
import type { AgentBlock } from "../../../../contracts/agent-blocks";
import type { AppLanguage } from "../../../../contracts/app-language";
import { createLogger } from "../../../lib/log";
import type { ToolContext } from "../../voice/brain/tools/types";
import { ANSWERS } from "./answers";
import { answersWhenAsked } from "./catalog";
import type { StarterContext } from "./context";
import { Figures } from "./figures";
import type { StarterMatch } from "./pick";

const log = createLogger("agent");

export type RunTool = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ response: Record<string, unknown>; block: AgentBlock | null }>;

export interface Prepared {
  text: string;
  blocks: AgentBlock[];
}

/** A question about a category or an amount the person named stands on that, not on what the opening would suggest. */
function answerable(match: StarterMatch, ctx: StarterContext): boolean {
  if (match.category) return Boolean(ctx.picture) && ctx.entries.filter((entry) => entry.category === match.category).length >= 3;
  // A salary the person names is split on its own: «لو مرتبي 8,000 أنظمه إزاي؟» needs no records.
  if (match.id === "split_salary" && match.amount) return true;
  return answersWhenAsked(match.id, ctx);
}

/** Null when the question cannot be answered here: the turn then goes on as an ordinary one. */
export async function prepareStarter(
  match: StarterMatch,
  ctx: StarterContext,
  lang: AppLanguage,
  tool: ToolContext,
  runTool: RunTool,
): Promise<Prepared | null> {
  try {
    if (!answerable(match, ctx)) return null;
    tool.ledger.nextBatch();
    const answer = await ANSWERS[match.id]({
      ctx,
      lang,
      match,
      figures: new Figures(tool.ledger, match.id, lang),
      channel: tool.channel,
      runTool,
      t: (ar, en) => (lang === "en" ? en : ar),
    });
    if (!answer) return null;
    const rest = answer.rest.filter(Boolean).join(" ");
    const parts = [[answer.verdict, ...(answer.lines ?? [])].join("\n"), rest, ...(answer.after?.length ? [answer.after.join("\n")] : [])];
    return { text: parts.filter(Boolean).join("\n\n"), blocks: answer.blocks ?? [] };
  } catch (error) {
    log.warn({ err: error, event: "agent.starter_prepare_failed", starter: match.id }, "A suggested question could not be answered");
    return null;
  }
}
