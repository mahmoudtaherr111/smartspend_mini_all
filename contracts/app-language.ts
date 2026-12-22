/** The app's language, as the phone sends it on every request (decision 0088). */
export type AppLanguage = "ar" | "en";

/**
 * The header the phone app names its language in. Not `Accept-Language`: a browser and iOS fill that one from the
 * device's settings, and it is the app's own choice that counts.
 */
export const APP_LANGUAGE_HEADER = "x-app-language";

/** English only when it is asked for by name: anything else, and builds that send nothing, read Arabic. */
export function appLanguageOf(value: unknown): AppLanguage {
  return typeof value === "string" && value.trim().toLowerCase() === "en" ? "en" : "ar";
}
