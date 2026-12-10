/**
 * The market data service, the one place the voice advisor (and anything else) asks for a price, a rate or a published
 * fact about Egyptian finance: gold, currencies, bank certificates and deposits, the Egyptian Exchange (information
 * only), and an in-domain search for the rest.
 *
 * What it guarantees (decision 0072):
 *   - every value comes with the page it was read from and the time it was looked up; a number the model wrote without
 *     a page behind it is never returned;
 *   - facts, never advice: no recommendation and no forecast (FRA Decree 57/2024), whatever is asked;
 *   - one shared Redis cache for everyone, and a degraded answer is never kept;
 *   - the model's cost is returned (`costUsd`) so the caller adds it to the call's cost, and every model call is in the
 *     AI ledger (channel `voice_market`, `voice_market_search`);
 *   - when Google Search is refused (the free key), the answer is `{ ok: false, reason: "search_unavailable" }` or a
 *     labelled reference value, never a guess.
 */
import { getSystemSettings } from "../../lib/settings-cache";
import { certificatesQuote } from "./certificates";
import { readMarketConfig } from "./config";
import { egxQuote } from "./egx";
import { fxQuote } from "./fx";
import { goldQuote } from "./gold";
import { failure } from "./serve";
import type { MarketCallContext, MarketQuoteInput, MarketQuoteResult } from "./types";

export { searchFinance } from "./search";
export type * from "./types";

export async function getMarketQuote(input: MarketQuoteInput, ctx: MarketCallContext): Promise<MarketQuoteResult> {
  const config = readMarketConfig(await getSystemSettings());
  if (!config.enabled[input.kind]) return failure("disabled");
  switch (input.kind) {
    case "gold":
      return goldQuote(input, ctx, config);
    case "fx":
      return fxQuote(input, ctx, config);
    case "certificates":
      return certificatesQuote(input, ctx, config);
    case "egx":
      return egxQuote(input, ctx, config);
    default:
      return failure("bad_request");
  }
}
