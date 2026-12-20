/**
 * Which assistant a user talks to, and what the admin allows. The choice is the user's, kept in
 * `user_profiles.preferences.assistant`, so the call, the chat and WhatsApp agree; the admin's settings say which
 * assistants are on, which Google voice each speaks with, and whether the call may laugh.
 */
import { and, eq, sql } from "drizzle-orm";
import { userProfiles } from "../../../db/schema";
import { db } from "../../queries/connection";
import { getSystemSettings } from "../../lib/settings-cache";
import { FALLBACK_PERSONA, isPersonaId, PERSONAS, type PersonaId } from "./index";
import { PERSONA_IDS } from "../../../contracts/personas";

export interface PersonaSettings {
  /** The assistants the admin has on, in the contract's order; never empty (both off reads as both on). */
  enabled: PersonaId[];
  voices: Record<PersonaId, string>;
  laughter: boolean;
}

/** The pure rule over the settings (`persona_<id>_enabled`, `persona_<id>_voice`, `persona_laughter`). */
export function readPersonaSettings(settings: Record<string, string | undefined>): PersonaSettings {
  const enabled = PERSONA_IDS.filter((id) => settings[`persona_${id}_enabled`] !== "false");
  const voices = Object.fromEntries(
    PERSONA_IDS.map((id) => [id, (settings[`persona_${id}_voice`] ?? "").trim() || PERSONAS[id].defaultVoice]),
  ) as Record<PersonaId, string>;
  return { enabled: enabled.length ? enabled : [...PERSONA_IDS], voices, laughter: settings.persona_laughter !== "false" };
}

export async function personaSettings(): Promise<PersonaSettings> {
  return readPersonaSettings(await getSystemSettings());
}

function preferencesOf(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

/** The user's saved choice, or null when they never chose. */
export async function savedPersona(userId: number, userType: string): Promise<PersonaId | null> {
  const [row] = await db
    .select({ preferences: userProfiles.preferences })
    .from(userProfiles)
    .where(and(eq(userProfiles.userId, userId), eq(userProfiles.userType, userType)))
    .limit(1);
  const choice = preferencesOf(row?.preferences).assistant;
  return isPersonaId(choice) ? choice : null;
}

/** Saves the choice without touching the rest of the preferences (one statement; the row is created if missing). */
export async function savePersona(userId: number, userType: string, persona: PersonaId): Promise<void> {
  await db
    .insert(userProfiles)
    .values({ userId, userType, preferences: { assistant: persona } })
    .onDuplicateKeyUpdate({
      set: {
        preferences: sql`JSON_SET(IF(JSON_TYPE(${userProfiles.preferences}) = 'OBJECT', ${userProfiles.preferences}, JSON_OBJECT()), '$.assistant', ${persona})`,
      },
    });
}

/**
 * The assistant that answers now: the one asked for (a call started with a choice) when the admin has it on, else
 * the user's saved one when on, else the first the admin has on (Loji unless she is off).
 */
export function pickPersona(
  requested: PersonaId | null | undefined,
  saved: PersonaId | null | undefined,
  settings: PersonaSettings,
): PersonaId {
  if (requested && settings.enabled.includes(requested)) return requested;
  if (saved && settings.enabled.includes(saved)) return saved;
  return settings.enabled.includes(FALLBACK_PERSONA) ? FALLBACK_PERSONA : settings.enabled[0];
}

/** The assistant a user talks to now, with the admin's settings (one read of each). */
export async function currentPersona(userId: number, userType: string): Promise<{ persona: PersonaId; settings: PersonaSettings; saved: PersonaId | null }> {
  const [settings, saved] = await Promise.all([personaSettings(), savedPersona(userId, userType)]);
  return { persona: pickPersona(null, saved, settings), settings, saved };
}
