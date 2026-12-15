/**
 * What the call has learned so far, as text, for a fresh provider session that continues it (CallSession renews the
 * session so earlier audio stops being billed on every turn, decision 0075). The new session has the conversation's
 * last lines as history but not the tool answers, so the figures already read go with it here, each with its ref,
 * and `calculate` can still use them instead of the call reading them again.
 */
import type { CallFact } from "./facts";

/** Facts carried to a renewed session: the newest ones, enough for the thread of a call. */
const MAX_FACTS = 30;

export function callSoFarText(facts: readonly CallFact[], instruction: string): string {
  const latest = new Map<string, CallFact>();
  for (const fact of facts) {
    // An out-of-date figure is not carried (the model would read it again anyway), and the instruction's own facts
    // are already there with their refs.
    // A draft's figures belong to a draft the call no longer waits on (a session is never renewed while one waits).
    // The opening facts are in the instruction already, read again with new refs.
    if (fact.stale || fact.source === "draft" || fact.source === "snapshot" || instruction.includes(`[${fact.ref}]`)) continue;
    const key = `${fact.label}|${fact.period ?? ""}|${fact.scope ?? ""}|${fact.unit}`;
    latest.delete(key);
    latest.set(key, fact);
  }
  const lines = [...latest.values()].slice(-MAX_FACTS).map((fact) => {
    const where = [fact.period, fact.scope === "business" ? "business" : undefined].filter(Boolean).join(", ");
    const from = fact.source === "user" ? ", as the user said" : "";
    // The exact value beside the spoken form: a renewed session that saw only «حوالي سبعة آلاف وستمية» did its sums in
    // its head with the rounding, and the calculator refused the rounded amount.
    const exact = fact.say.includes(String(fact.value)) ? "" : ` (= ${fact.value} ${fact.unit})`;
    return `- [${fact.ref}] ${fact.label}${where ? ` (${where})` : ""}${from}: ${fact.say}${exact}`;
  });
  if (!lines.length) return "";
  return `\n\nREAD EARLIER IN THIS CALL (still current; every sum still goes through calculate, with these refs, never in your head):\n${lines.join("\n")}`;
}
