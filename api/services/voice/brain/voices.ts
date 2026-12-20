/**
 * The voices the call can speak with: Google's prebuilt Egyptian Arabic voices for gemini-4-live (listed on
 * 2026-12-10 with scripts/voice-lab/list-voices.ts). Each assistant speaks with one of them (decision 0085,
 * `persona_<id>_voice`); a voice's gender maps an old app's voice choice to an assistant.
 */
export type VoiceGender = "female" | "male" | "neutral";

export const EGYPTIAN_VOICES: Record<string, { gender: VoiceGender; pitch: string }> = {
  "ar-eg-advisor-11": { gender: "female", pitch: "low" },
  "ar-eg-advisor-12": { gender: "female", pitch: "high" },
  "ar-eg-advisor-4": { gender: "female", pitch: "low" },
  "ar-eg-advisor-5": { gender: "female", pitch: "high" },
  "ar-eg-advisor-6": { gender: "male", pitch: "low" },
  "ar-eg-advisor-7": { gender: "male", pitch: "low" },
  "ar-eg-advisor-8": { gender: "male", pitch: "high" },
  "ar-eg-advisor-9": { gender: "female", pitch: "medium" },
  "ar-eg-assistant-1": { gender: "female", pitch: "high" },
  "ar-eg-assistant-10": { gender: "female", pitch: "medium" },
  "ar-eg-assistant-11": { gender: "male", pitch: "low" },
  "ar-eg-assistant-12": { gender: "female", pitch: "high" },
  "ar-eg-assistant-3": { gender: "male", pitch: "low" },
  "ar-eg-assistant-5": { gender: "female", pitch: "medium" },
  "ar-eg-assistant-6": { gender: "male", pitch: "low" },
  "ar-eg-assistant-7": { gender: "female", pitch: "high" },
  "ar-eg-assistant-8": { gender: "male", pitch: "low" },
  "ar-eg-assistant-9": { gender: "male", pitch: "medium" },
  "ar-eg-commercial-1": { gender: "male", pitch: "low" },
  "ar-eg-commercial-10": { gender: "female", pitch: "high" },
  "ar-eg-commercial-11": { gender: "male", pitch: "low" },
  "ar-eg-commercial-13": { gender: "female", pitch: "high" },
  "ar-eg-commercial-6": { gender: "female", pitch: "medium" },
  "ar-eg-commercial-8": { gender: "male", pitch: "low" },
  "ar-eg-commercial-9": { gender: "female", pitch: "high" },
  "ar-eg-concierge-1": { gender: "male", pitch: "low" },
  "ar-eg-concierge-10": { gender: "male", pitch: "low" },
  "ar-eg-concierge-12": { gender: "male", pitch: "low" },
  "ar-eg-concierge-3": { gender: "female", pitch: "low" },
  "ar-eg-concierge-4": { gender: "male", pitch: "low" },
  "ar-eg-concierge-5": { gender: "female", pitch: "high" },
  "ar-eg-concierge-6": { gender: "male", pitch: "low" },
  "ar-eg-concierge-7": { gender: "female", pitch: "high" },
  "ar-eg-concierge-8": { gender: "male", pitch: "low" },
  "ar-eg-concierge-9": { gender: "female", pitch: "high" },
  "ar-eg-csagent-1": { gender: "male", pitch: "low" },
  "ar-eg-csagent-12": { gender: "male", pitch: "high" },
  "ar-eg-csagent-2": { gender: "female", pitch: "medium" },
  "ar-eg-csagent-3": { gender: "female", pitch: "high" },
  "ar-eg-csagent-5": { gender: "female", pitch: "medium" },
  "ar-eg-csagent-6": { gender: "male", pitch: "low" },
  "ar-eg-csagent-7": { gender: "female", pitch: "low" },
  "ar-eg-csagent-9": { gender: "male", pitch: "low" },
  "ar-eg-podcaster-1": { gender: "male", pitch: "low" },
  "ar-eg-podcaster-10": { gender: "female", pitch: "high" },
  "ar-eg-podcaster-11": { gender: "female", pitch: "low" },
  "ar-eg-podcaster-12": { gender: "male", pitch: "low" },
  "ar-eg-podcaster-2": { gender: "female", pitch: "high" },
  "ar-eg-podcaster-3": { gender: "male", pitch: "low" },
  "ar-eg-podcaster-4": { gender: "female", pitch: "medium" },
  "ar-eg-podcaster-5": { gender: "male", pitch: "low" },
  "ar-eg-podcaster-6": { gender: "male", pitch: "low" },
  "ar-eg-podcaster-7": { gender: "female", pitch: "high" },
  "ar-eg-podcaster-8": { gender: "male", pitch: "medium" },
  "ar-eg-podcaster-9": { gender: "female", pitch: "medium" },
  "ar-eg-storyteller-1": { gender: "female", pitch: "high" },
  "ar-eg-storyteller-10": { gender: "male", pitch: "low" },
  "ar-eg-storyteller-11": { gender: "female", pitch: "medium" },
  "ar-eg-storyteller-12": { gender: "female", pitch: "high" },
  "ar-eg-storyteller-2": { gender: "male", pitch: "low" },
  "ar-eg-storyteller-3": { gender: "male", pitch: "low" },
  "ar-eg-storyteller-4": { gender: "female", pitch: "medium" },
  "ar-eg-storyteller-5": { gender: "male", pitch: "low" },
  "ar-eg-storyteller-6": { gender: "female", pitch: "low" },
  "ar-eg-storyteller-7": { gender: "female", pitch: "high" },
  "ar-eg-storyteller-8": { gender: "male", pitch: "low" },
  "ar-eg-storyteller-9": { gender: "male", pitch: "low" },
  "ar-eg-techagent-1": { gender: "male", pitch: "low" },
  "ar-eg-techagent-12": { gender: "male", pitch: "low" },
  "ar-eg-techagent-3": { gender: "male", pitch: "low" },
  "ar-eg-techagent-5": { gender: "female", pitch: "medium" },
  "ar-eg-techagent-6": { gender: "female", pitch: "high" },
  "ar-eg-techagent-7": { gender: "female", pitch: "high" },
  "ar-eg-techagent-8": { gender: "male", pitch: "low" },
  "ar-eg-techagent-9": { gender: "neutral", pitch: "low" },
  "ar-eg-training-10": { gender: "male", pitch: "medium" },
  "ar-eg-training-11": { gender: "female", pitch: "high" },
  "ar-eg-training-3": { gender: "female", pitch: "medium" },
  "ar-eg-training-4": { gender: "male", pitch: "low" },
  "ar-eg-training-5": { gender: "female", pitch: "medium" },
  "ar-eg-training-6": { gender: "male", pitch: "low" },
  "ar-eg-training-7": { gender: "neutral", pitch: "high" },
  "ar-eg-training-8": { gender: "male", pitch: "low" },
  "ar-eg-training-9": { gender: "female", pitch: "high" },
  "ar-eg-tutor-10": { gender: "female", pitch: "medium" },
  "ar-eg-tutor-11": { gender: "female", pitch: "high" },
  "ar-eg-tutor-12": { gender: "male", pitch: "high" },
  "ar-eg-tutor-5": { gender: "male", pitch: "low" },
  "ar-eg-tutor-6": { gender: "male", pitch: "low" },
  "ar-eg-tutor-7": { gender: "female", pitch: "low" },
  "ar-eg-tutor-8": { gender: "male", pitch: "low" },
  "ar-eg-tutor-9": { gender: "male", pitch: "low" },
};

/** Short Arabic names: the assistants' own voices by their names, a few others by how they sound; the rest by gender and pitch. */
const LABELS: Record<string, string> = {
  "ar-eg-commercial-9": "لوجي",
  "ar-eg-storyteller-8": "حازم",
  "ar-eg-csagent-2": "صوت ست ودود",
  "ar-eg-csagent-9": "صوت راجل قريب",
  "ar-eg-podcaster-9": "صوت ست هادي",
  "ar-eg-concierge-4": "صوت راجل دافي",
};

export function voiceGender(id: string): VoiceGender {
  return EGYPTIAN_VOICES[id]?.gender ?? "neutral";
}

export function voiceLabel(id: string): string {
  if (LABELS[id]) return LABELS[id];
  const voice = EGYPTIAN_VOICES[id];
  if (!voice) return id;
  const who = voice.gender === "female" ? "صوت ست" : voice.gender === "male" ? "صوت راجل" : "صوت";
  const pitch = voice.pitch === "low" ? "تخين" : voice.pitch === "high" ? "رفيع" : "متوسط";
  return `${who} ${pitch}`;
}

/** The voice the user asked for when the admin offers it, else the admin's first (default) voice. */
export function resolveVoice(requested: string | undefined | null, offered: string[]): string {
  const allowed = offered.filter((id) => Object.hasOwn(EGYPTIAN_VOICES, id));
  const list = allowed.length ? allowed : ["ar-eg-csagent-2"];
  return requested && list.includes(requested) ? requested : list[0];
}
