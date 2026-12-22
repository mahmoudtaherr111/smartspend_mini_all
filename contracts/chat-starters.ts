/**
 * The questions the chat suggests before the first word (`chat.getQuickActions`). The server picks them from the
 * person's own records, so each one has a good answer waiting; the app shows them as they come, in its language.
 */

/** What the app draws beside a suggestion; an app that does not know a name draws its default mark. */
export const STARTER_ICONS = [
  "pulse",
  "calendar",
  "wallet",
  "pie",
  "trim",
  "repeat",
  "compare",
  "due",
  "subscription",
  "target",
  "split",
  "save",
  "budget",
  "spark",
  "record",
  "market",
  "bank",
] as const;

export type StarterIcon = (typeof STARTER_ICONS)[number];

export interface ChatStarter {
  /** Stable name of the question, whatever its words. */
  id: string;
  /** What the person reads. The same as `prompt`: what is tapped is what is asked. */
  label: string;
  prompt: string;
  icon: StarterIcon;
}

/** How many the opening shows. */
export const STARTERS_SHOWN = 4;
