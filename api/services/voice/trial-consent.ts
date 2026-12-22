/**
 * The user's agreement to calls on free Google projects (decision 0087). On its unpaid tier Google may use what is sent
 * to improve its products, and people may read it, so nobody's call goes there before they were told and said yes.
 * Kept in `user_profiles.preferences.voiceTrial` as the version of the text agreed to and when; a new text (a higher
 * version) asks again.
 */
import { and, eq, sql } from "drizzle-orm";
import { userProfiles } from "../../../db/schema";
import { VOICE_TRIAL_CONSENT_VERSION } from "../../../contracts/voice-protocol";
import { db } from "../../queries/connection";

interface UserRef {
  id: number;
  type: string;
}

export async function hasTrialConsent(user: UserRef): Promise<boolean> {
  const [row] = await db
    .select({ version: sql<string | null>`JSON_UNQUOTE(JSON_EXTRACT(${userProfiles.preferences}, '$.voiceTrial.version'))` })
    .from(userProfiles)
    .where(and(eq(userProfiles.userId, user.id), eq(userProfiles.userType, user.type)))
    .limit(1);
  return Number(row?.version ?? 0) >= VOICE_TRIAL_CONSENT_VERSION;
}

/** Records the answer without touching the other preferences; `false` takes the agreement back. */
export async function saveTrialConsent(user: UserRef, agreed: boolean, now = new Date()): Promise<void> {
  const value = { version: agreed ? VOICE_TRIAL_CONSENT_VERSION : 0, at: now.toISOString() };
  await db
    .insert(userProfiles)
    .values({ userId: user.id, userType: user.type, preferences: { voiceTrial: value } })
    .onDuplicateKeyUpdate({
      set: {
        preferences: sql`JSON_SET(IF(JSON_TYPE(${userProfiles.preferences}) = 'OBJECT', ${userProfiles.preferences}, JSON_OBJECT()), '$.voiceTrial', CAST(${JSON.stringify(value)} AS JSON))`,
      },
    });
}
