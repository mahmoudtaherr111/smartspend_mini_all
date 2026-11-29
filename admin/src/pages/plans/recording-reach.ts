/**
 * How many smart recordings a plan's monthly tokens allow. A reading starts only when what is left covers what one
 * reading reserves (`reserve`); it is then charged what it really used (`each`, the measured average, or the
 * reserve itself when there is not enough history).
 */
export interface Reach {
  /** Recordings the tokens allow in a month. */
  recordings: number;
  /** Tokens that would let every recording of the monthly limit through; 0 when there is no monthly limit. */
  needed: number;
  state: "off" | "short" | "tokens_decide" | "enough";
}

export function recordingReachOf(input: { tokens: number; monthly: number; reserve: number; each: number }): Reach {
  const { tokens, monthly, reserve } = input;
  const each = Math.max(1, input.each);
  const recordings = tokens <= 0 || tokens < reserve ? 0 : Math.floor((tokens - reserve) / each) + 1;
  const needed = monthly > 0 ? reserve + (monthly - 1) * each : 0;
  const state = tokens <= 0 ? "off" : monthly === 0 ? "tokens_decide" : recordings < monthly ? "short" : "enough";
  return { recordings, needed, state };
}
