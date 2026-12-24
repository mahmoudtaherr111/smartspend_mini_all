/**
 * How often a password may be tried by someone who is already past the sign-in screen's own protection: a signed-in
 * phone that changes the password, or a proved number that signs in by code. Every try is counted before the password is
 * compared, so past the limit the right one is refused too.
 */
import { createRateLimiter } from "./rate-limit";

const guesses = createRateLimiter(5, 15 * 60 * 1000);

/** `who` names whoever is guessing (a session, a proved number), so one of them cannot use up another's tries. */
export async function countPasswordGuess(who: string): Promise<void> {
  await guesses.hit(`password-guess:${who}`, "جربت كتير. استنى ربع ساعة وجرّب تاني.");
}
