/**
 * The market service's settings, read once per call from `getSystemSettings()` and turned into typed values with the
 * defaults of contracts/market.ts. A malformed value falls back to its default instead of failing a call.
 */
import {
  MARKET_DEFAULT_DOMAINS,
  MARKET_DEFAULT_TOPICS,
  MARKET_DEFAULT_TTL_MINUTES,
  MARKET_SWITCHES,
  parseCertificatesTable,
  parseMarketBounds,
  parseMarketList,
  type CertificatesTable,
  type MarketBounds,
  type MarketSwitch,
} from "../../../contracts/market";
import { geminiFallbackChain } from "../../lib/model-mapper";

export interface MarketConfig {
  enabled: Record<MarketSwitch, boolean>;
  ttlSeconds: Record<MarketSwitch, number>;
  models: string[];
  timeoutMs: number;
  deadlineMs: number;
  bounds: Record<string, MarketBounds>;
  goldParityTolerancePct: number;
  fxTolerancePct: number;
  requireEvidence: boolean;
  goldParityFallback: boolean;
  fxReferenceFallback: boolean;
  userDailyLookups: number;
  callLookups: number;
  globalDailyLookups: number;
  searchUserDaily: number;
  searchCall: number;
  searchFeeUsd: number;
  groundingBackoffSeconds: number;
  failureCooldownSeconds: number;
  domains: string[];
  topics: string[];
  certificates: CertificatesTable;
  certificatesFreshDays: number;
  /** What changes a looked-up value when it changes: part of every cache key (decision 0013). */
  fingerprint: string;
}

function int(raw: string | undefined, fallback: number, min = 0): number {
  const value = Number.parseInt(String(raw ?? "").trim(), 10);
  return Number.isFinite(value) && value >= min ? value : fallback;
}

function num(raw: string | undefined, fallback: number, min = 0): number {
  const value = Number(String(raw ?? "").trim());
  return raw !== undefined && String(raw).trim() !== "" && Number.isFinite(value) && value >= min ? value : fallback;
}

function flag(raw: string | undefined, fallback: boolean): boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  return fallback;
}

/** A short stable hash of a string, for cache keys. */
export function shortHash(text: string): string {
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0;
  return (hash >>> 0).toString(36);
}

export function readMarketConfig(settings: Record<string, string>): MarketConfig {
  const enabled = {} as Record<MarketSwitch, boolean>;
  const ttlSeconds = {} as Record<MarketSwitch, number>;
  for (const name of MARKET_SWITCHES) {
    enabled[name] = flag(settings[`market_enabled_${name}`], true);
    ttlSeconds[name] = int(settings[`market_ttl_${name}_minutes`], MARKET_DEFAULT_TTL_MINUTES[name], 1) * 60;
  }
  const bounds = parseMarketBounds(settings.market_bounds);
  const certificates = parseCertificatesTable(settings.market_certificates_table, bounds.certificate_rate_pct);
  const domains = parseMarketList(settings.market_search_domains).map((domain) => domain.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, ""));
  const topics = parseMarketList(settings.market_search_topics);
  const config: Omit<MarketConfig, "fingerprint"> = {
    enabled,
    ttlSeconds,
    models: geminiFallbackChain(settings.market_model?.trim() || "gemini-3.5-flash-lite"),
    timeoutMs: int(settings.market_lookup_timeout_ms, 6_000, 500),
    deadlineMs: int(settings.market_lookup_deadline_ms, 10_000, 1_000),
    bounds,
    goldParityTolerancePct: num(settings.market_gold_parity_tolerance_pct, 20),
    fxTolerancePct: num(settings.market_fx_tolerance_pct, 8),
    requireEvidence: flag(settings.market_require_evidence, true),
    goldParityFallback: flag(settings.market_gold_parity_fallback, true),
    fxReferenceFallback: flag(settings.market_fx_reference_fallback, true),
    userDailyLookups: int(settings.market_user_daily_lookups, 40),
    callLookups: int(settings.market_call_lookups, 8),
    globalDailyLookups: int(settings.market_global_daily_lookups, 500),
    searchUserDaily: int(settings.market_search_user_daily, 10),
    searchCall: int(settings.market_search_call, 3),
    searchFeeUsd: num(settings.market_search_fee_usd, 0.014),
    groundingBackoffSeconds: int(settings.market_grounding_backoff_seconds, 300),
    failureCooldownSeconds: int(settings.market_failure_cooldown_seconds, 90),
    domains: domains.length ? domains : [...MARKET_DEFAULT_DOMAINS],
    topics: topics.length ? topics : [...MARKET_DEFAULT_TOPICS],
    certificates,
    certificatesFreshDays: int(settings.market_certificates_fresh_days, 7, 1),
  };
  const fingerprint = shortHash(
    JSON.stringify([
      config.bounds,
      config.goldParityTolerancePct,
      config.fxTolerancePct,
      config.requireEvidence,
      config.goldParityFallback,
      config.fxReferenceFallback,
      config.domains,
    ]),
  );
  return { ...config, fingerprint };
}
