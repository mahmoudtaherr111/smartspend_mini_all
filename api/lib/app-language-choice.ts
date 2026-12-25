/**
 * The language each person's app is in, kept in `user_profiles.preferences.language` (decision 0088): what is sent with
 * no request to read it from (a reminder, a notification, a report made at night) follows the app they last used.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { appLanguageOf, type AppLanguage } from "../../contracts/app-language";
import { userProfiles } from "../../db/schema";
import { db } from "../queries/connection";
import { env } from "./env";
import { createLogger } from "./log";

const log = createLogger("app-language");

/** What this process last saved for each person, so an ordinary request writes nothing. */
const saved = new Map<string, AppLanguage>();
const MAX_REMEMBERED = 20_000;

/** Saves the app's language when it is new or has changed. Never blocks or fails the request. */
export function noteAppLanguage(user: { id: number; type: string }, language: AppLanguage): void {
  // Unit tests run procedures without a database of their own.
  if (env.NODE_ENV === "test") return;
  const key = `${user.type}:${user.id}`;
  if (saved.get(key) === language) return;
  if (saved.size >= MAX_REMEMBERED) saved.clear();
  saved.set(key, language);
  void saveAppLanguage(user, language).catch((error: unknown) => {
    saved.delete(key);
    log.warn({ err: error, event: "app_language.save_failed" }, "Could not save the app's language");
  });
}

/** One statement, the rest of the preferences untouched; nobody who reads Arabic gets a profile row just for that. */
export async function saveAppLanguage(user: { id: number; type: string }, language: AppLanguage): Promise<void> {
  const preferences = sql`JSON_SET(IF(JSON_TYPE(${userProfiles.preferences}) = 'OBJECT', ${userProfiles.preferences}, JSON_OBJECT()), '$.language', ${language})`;
  if (language === "ar") {
    await db
      .update(userProfiles)
      .set({ preferences })
      .where(
        and(
          eq(userProfiles.userId, user.id),
          eq(userProfiles.userType, user.type),
          sql`JSON_UNQUOTE(JSON_EXTRACT(${userProfiles.preferences}, '$.language')) = 'en'`,
        ),
      );
    return;
  }
  await db
    .insert(userProfiles)
    .values({ userId: user.id, userType: user.type, preferences: { language } })
    .onDuplicateKeyUpdate({ set: { preferences } });
}

/** The same for many people at once, by `type:id`; a person not in the map reads Arabic. */
export async function savedAppLanguages(people: Array<{ userId: number; userType: string }>): Promise<Map<string, AppLanguage>> {
  const byType = new Map<string, number[]>();
  for (const person of people) byType.set(person.userType, [...(byType.get(person.userType) ?? []), person.userId]);
  const found = new Map<string, AppLanguage>();
  for (const [userType, ids] of byType) {
    const rows = await db
      .select({ userId: userProfiles.userId, language: sql<string | null>`JSON_UNQUOTE(JSON_EXTRACT(${userProfiles.preferences}, '$.language'))` })
      .from(userProfiles)
      .where(and(eq(userProfiles.userType, userType), inArray(userProfiles.userId, ids)));
    for (const row of rows) found.set(`${userType}:${row.userId}`, appLanguageOf(row.language));
  }
  return found;
}

/** The language of a person's app, for what is sent without a request; Arabic when it was never named. */
export async function savedAppLanguage(userId: number, userType: string): Promise<AppLanguage> {
  const [row] = await db
    .select({ language: sql<string | null>`JSON_UNQUOTE(JSON_EXTRACT(${userProfiles.preferences}, '$.language'))` })
    .from(userProfiles)
    .where(and(eq(userProfiles.userId, userId), eq(userProfiles.userType, userType)))
    .limit(1);
  return appLanguageOf(row?.language);
}
