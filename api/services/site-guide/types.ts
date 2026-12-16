import type { Artifact, DataNeed, ResolvedFact } from "../ai-kernel/types";

/**
 * A screen a guide topic names: its string key in the phone app's Arabic strings, the exact name the user sees, and
 * its route when it is a screen of its own (`mobile/app/lib/src/routing/app_router.dart`).
 */
export interface SiteGuideScreen {
  key: string;
  name: string;
  route?: string;
}

export interface SiteGuideChunk {
  id: string;
  title: string;
  area:
    | "wallet"
    | "card"
    | "expenses"
    | "goals"
    | "reports"
    | "plans"
    | "people"
    | "budgets"
    | "commitments"
    | "business"
    | "settings"
    | "account"
    | "ai";
  tags: string[];
  content: string;
  steps: string[];
  /** Every screen the steps name, checked against the app by `knowledge-base.test.ts`. */
  screens: SiteGuideScreen[];
  /** The route a guide card opens when it is not the first screen of its own (a card that lives on a menu). */
  open?: string;
}

export interface SiteGuideSearchResult {
  query: string;
  chunks: Array<SiteGuideChunk & { score: number }>;
  facts: ResolvedFact[];
  artifacts: Artifact[];
  errors: string[];
  cacheHits: string[];
}

export interface SiteGuideResolverResult {
  facts: ResolvedFact[];
  artifacts: Artifact[];
  errors: string[];
  cacheHits: string[];
  handledNeeds: DataNeed[];
}
