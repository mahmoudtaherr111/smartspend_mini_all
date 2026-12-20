/**
 * The app's two assistants (decision 0085): Loji, a light-hearted woman, and Hazem, a calm and direct man. One brain,
 * one memory and one set of rules; each has a name, a voice and a way of talking. The ids are shared by the API, the
 * console and the apps; the words each one is told live in `api/services/personas/`.
 */
export const PERSONA_IDS = ["loji", "hazem"] as const;
export type PersonaId = (typeof PERSONA_IDS)[number];

export interface PersonaInfo {
  id: PersonaId;
  nameAr: string;
  nameEn: string;
  /** How the assistant speaks of itself ("أنا فاهمة" or "أنا فاهم"), and which verb forms the app's labels use. */
  gender: "female" | "male";
  /** Google's prebuilt Egyptian voice, chosen by the owner by ear in the lab of 2026-12-20; the admin may change it. */
  defaultVoice: string;
  /** One line about how it talks, for the choice screen. */
  taglineAr: string;
  taglineEn: string;
}

export const PERSONAS: Record<PersonaId, PersonaInfo> = {
  loji: {
    id: "loji",
    nameAr: "لوجي",
    nameEn: "Loji",
    gender: "female",
    defaultVoice: "ar-eg-commercial-9",
    taglineAr: "دمها خفيف وبتهزر، وفاهمة في الفلوس وبتقولك الصراحة.",
    taglineEn: "Light-hearted and quick to laugh, knows money and tells you straight.",
  },
  hazem: {
    id: "hazem",
    nameAr: "حازم",
    nameEn: "Hazem",
    gender: "male",
    defaultVoice: "ar-eg-storyteller-8",
    taglineAr: "هادي وصريح، كلامه قليل ومحدد، وبيفكّرك باللي وعدت نفسك بيه.",
    taglineEn: "Calm and direct, few words, keeps you to what you promised yourself.",
  },
};

export function isPersonaId(value: unknown): value is PersonaId {
  return typeof value === "string" && (PERSONA_IDS as readonly string[]).includes(value);
}
