/** The app's language kept for what is sent without a request (decision 0088), on a disposable MySQL. */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { savedAppLanguage, saveAppLanguage } from "../api/lib/app-language-choice";
import { db } from "../api/queries/connection";
import { userProfiles } from "../db/schema";

const user = { id: 900_880, type: "local" };
const own = and(eq(userProfiles.userId, user.id), eq(userProfiles.userType, user.type));

describe.runIf(process.env.RUN_DB_INTEGRATION === "1")("the saved app language", () => {
  const clean = () => db.delete(userProfiles).where(own);
  beforeEach(async () => void (await clean()));
  afterAll(async () => void (await clean()));

  it("is Arabic, with no profile written, until an app in English says so", async () => {
    await saveAppLanguage(user, "ar");
    expect(await db.select().from(userProfiles).where(own)).toHaveLength(0);
    expect(await savedAppLanguage(user.id, user.type)).toBe("ar");
    await saveAppLanguage(user, "en");
    expect(await savedAppLanguage(user.id, user.type)).toBe("en");
  });

  it("changes back and forth and keeps the other preferences", async () => {
    await db.insert(userProfiles).values({ userId: user.id, userType: user.type, preferences: { persona: "hazem" } });
    await saveAppLanguage(user, "en");
    await saveAppLanguage(user, "ar");
    expect(await savedAppLanguage(user.id, user.type)).toBe("ar");
    const [row] = await db.select({ preferences: userProfiles.preferences }).from(userProfiles).where(own);
    expect(row.preferences).toMatchObject({ persona: "hazem", language: "ar" });
  });

  it("belongs to the pair of id and kind of account", async () => {
    await saveAppLanguage(user, "en");
    expect(await savedAppLanguage(user.id, "oauth")).toBe("ar");
  });
});
