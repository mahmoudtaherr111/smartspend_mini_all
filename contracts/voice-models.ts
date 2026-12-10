/**
 * The Gemini models the voice call can be set to use, shared by the server (model-mapper, entitlements) and the admin
 * console's voice section. Checked against Google's API on 2026-09-24/25; see docs/decisions/0006-gemini-model-chain.md.
 */

/**
 * Live models for the call itself. gemini-4-live (released 2026-12-02) runs every call; its thinking level is fixed
 * for a session, so the session stays at MINIMAL (fast, reliable tool calls) and deep reasoning goes to the analyst.
 * What a call costs is measured from its tokens (thinking included), never a fixed factor from an earlier test.
 */
export const VOICE_LIVE_MODELS = [{ id: "gemini-4-live", label: "Gemini 4 Live" }] as const;

/** The live session's thinking level (MINIMAL recommended: lab 2026-12-10, see the settings registry). */
export const VOICE_SESSION_THINKING = ["minimal", "low", "medium", "high"] as const;

/** How deep the analyst may think on one question; `off` turns deep analysis off for a plan. */
export const VOICE_ANALYSIS_LEVELS = ["off", "low", "medium", "high"] as const;

/** Text models the analyst can run on when no admin AI route is set for it (strongest reasoning first). */
export const VOICE_ANALYST_MODELS = [
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen (أقوى تفكير)" },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (متوازن)" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite (سريع ورخيص)" },
] as const;

/** Google's text models, strongest first: the chain a busy model falls back along. */
export const GEMINI_TEXT_MODELS = [
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (الأقوى، أبطأ)" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite (سريع)" },
  { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite (الأرخص)" },
] as const;

