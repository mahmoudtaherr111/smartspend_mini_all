/**
 * What the month picture finds worth a word (a balance below zero, a subscription recorded twice) is in every turn's
 * facts, so the assistant kept repeating it: one entry recorded twice came up in nine of thirty-five answers, greetings
 * included. What an answer has said is remembered for a few days, and the next turns are told to leave it out unless
 * the person asks.
 */
import { createLogger } from "../../lib/log";
import { stateGet, stateSet } from "../../lib/redis-client";
import type { MoneyPicture } from "../finance-semantic-layer/money-picture";

const log = createLogger("agent");
const TOLD_SECONDS = 3 * 24 * 60 * 60;

type AlertUser = { id: number; type: string };
type Alerts = Pick<MoneyPicture, "negativeWallets" | "repeatedCharges">;

const toldKey = (user: AlertUser) => `agent:alerts-told:${user.type}:${user.id}`;

const NEGATIVE = /سالب|تحت الصفر|negative|below zero/i;
const REPEATED = /مرتين|مرات|مكرر|twice|times|duplicate/i;

/** The alerts of a picture, each by a stable id, with how an answer that said it reads. */
function alertsOf(picture: Alerts): Array<{ id: string; what: string; saidIn: (text: string) => boolean }> {
  return [
    ...picture.negativeWallets.map((wallet) => ({
      id: `wallet:${wallet.name}`,
      what: `the balance of «${wallet.name}» below zero`,
      saidIn: (text: string) => NEGATIVE.test(text) && text.toLowerCase().includes(wallet.name.toLowerCase()),
    })),
    ...picture.repeatedCharges.map((charge) => ({
      id: `repeat:${charge.label}`,
      what: `«${charge.label}» recorded ${charge.count} times`,
      saidIn: (text: string) => REPEATED.test(text) && text.includes(charge.label.split(/\s+/).at(-1) ?? charge.label),
    })),
  ];
}

/** Which of the picture's alerts an answer already told this person, these days. */
export async function alertsTold(user: AlertUser, picture: Alerts | null): Promise<string[]> {
  if (!picture || !alertsOf(picture).length) return [];
  try {
    const stored: unknown = JSON.parse((await stateGet(toldKey(user))) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch (error) {
    log.warn({ err: error, event: "agent.alerts_read_failed" }, "Which alerts were already told could not be read");
    return [];
  }
}

/** The line that keeps an alert already told out of this answer, or null when none was. */
export function toldNote(told: string[], picture: Alerts | null): string | null {
  const again = picture ? alertsOf(picture).filter((alert) => told.includes(alert.id)) : [];
  return again.length ? `Already told to them these days, so leave it out unless they ask about it: ${again.map((alert) => alert.what).join("; ")}.` : null;
}

/** Remembers the alerts an answer said. */
export async function noteAlertsTold(user: AlertUser, picture: Alerts | null, told: string[], answer: string): Promise<void> {
  const fresh = picture ? alertsOf(picture).filter((alert) => !told.includes(alert.id) && alert.saidIn(answer)) : [];
  if (!fresh.length) return;
  try {
    await stateSet(toldKey(user), TOLD_SECONDS, JSON.stringify([...told, ...fresh.map((alert) => alert.id)].slice(-20)));
  } catch (error) {
    log.warn({ err: error, event: "agent.alerts_write_failed" }, "The alerts told could not be kept");
  }
}
