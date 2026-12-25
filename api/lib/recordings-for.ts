/** How many readings `tokens` pay for: one starts while what is left covers its reservation, then takes what it `usually` does. */
export function recordingsFor(tokens: number, readingReserve: number, usually: number): number {
  return tokens <= 0 || tokens < readingReserve ? 0 : 1 + Math.floor((tokens - readingReserve) / Math.max(1, usually));
}
