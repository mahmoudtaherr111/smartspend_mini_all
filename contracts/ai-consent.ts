/**
 * What a person agrees to before anything they write, say, photograph or ask is read by an AI company
 * (docs/decisions/0094-ai-reads-only-after-a-yes.md). The app shows the text and sends back the version it showed; the
 * server keeps each yes with its version and date, and refuses to call a model without a current one.
 */

/** The version of the text the app shows (`aiConsent*` in app_ar.arb). A new text gets a new version, and asks again. */
export const AI_CONSENT_TEXT_VERSION = "2026-12-24";

/** What a refusal carries in `data.limitKind`, so the app shows the question instead of an error. */
export const AI_CONSENT_LIMIT_KIND = "ai_consent";
