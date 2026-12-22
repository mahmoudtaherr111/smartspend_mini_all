/**
 * The monthly report in the app's language (docs/decisions/0088-the-interface-language-is-the-whole-language.md). The
 * Arabic instructions stay as they are and an English app adds a rule after them; a month keeps one stored report per
 * language, so changing the language never shows the other one's text.
 */
import type { AppLanguage } from "../../contracts/app-language";
import { englishCategoryNames } from "../../contracts/category-names";

/** `ai_summaries.period` of a monthly report. */
export function monthlySummaryPeriod(language: AppLanguage): string {
  return language === "en" ? "monthly:en" : "monthly";
}

/** Added after the report's instructions; it replaces what they say about the language. */
export const REPORT_IN_ENGLISH = `

[LANGUAGE: ENGLISH] The reader's app is in English. This replaces every instruction above about writing Arabic or Egyptian Arabic: write response_text and every alert in plain, warm English, the length counted in English words. Keep the JSON keys as they are. Write amounts as "EGP 500", with the figures exactly as given. Keep names of people and shops as recorded. Say categories in English: ${[...englishCategoryNames().categories].map(([arabic, english]) => `${arabic} = ${english}`).join("; ")}.`;

/** The report's fixed instruction, which speaks of the Egyptian dialect, for a reader in English. */
export function reportSystemPrompt(arabic: string, language: AppLanguage): string {
  return language === "en" ? `${arabic}${REPORT_IN_ENGLISH}` : arabic;
}
