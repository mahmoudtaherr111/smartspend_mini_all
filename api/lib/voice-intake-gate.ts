/**
 * One policy for accepting a recording, applied before anything is paid for, for the app's voice notes and WhatsApp's
 * (api/services/recording/speech.ts).
 *
 * Its length is measured from its own frames (api/lib/audio-length.ts): what the phone says about it is not asked, and
 * a file whose length cannot be read is not accepted. That length is held to the plan's seconds, and is what the
 * month is charged.
 *
 * Pure: settings, usage and the measured length in, a verdict out.
 */

/** The formats both the transcription providers and the measuring of the length read. */
const ALLOWED_AUDIO_TYPES = new Set([
  "audio/ogg",
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/wav",
  "audio/x-wav",
  "audio/aac",
]);

/** ~10MB of base64. Kept here so both endpoints cannot drift apart on it. */
export const MAX_AUDIO_BASE64_LENGTH = 13_333_333;

/** The phone stops a recording at the plan's limit, or at what is left of the month, by its own clock; the file may hold a little more. */
const RECORDER_SLACK_SECONDS = 2;

export interface VoicePlanLimits {
  /** Seconds per calendar cycle. 0 means unlimited. */
  monthly: number;
  /** Seconds in a single recording. */
  perRequest: number;
}

export interface VoiceIntakeInput {
  plan: string;
  mimeType: string;
  /** Base64 payload, with or without a data: prefix. */
  audioBase64: string;
  /** The length counted from the file's own frames; null when it could not be. */
  measuredSeconds: number | null;
  /** Seconds already spent in this cycle. */
  usedSeconds: number;
  limits: VoicePlanLimits;
}

export type VoiceRejection =
  | "invalid_duration"
  | "payload_too_large"
  | "unsupported_media_type"
  | "per_request_limit"
  | "monthly_limit_reached"
  | "monthly_limit_exceeded";

export interface VoiceIntakeVerdict {
  allowed: boolean;
  reason?: VoiceRejection;
  /** Arabic, user-facing. Present only on a rejection. */
  message?: string;
  /** The measured length in whole seconds, at least one: what the month is charged. */
  billableSeconds: number;
  /** Seconds left after this request, or -1 when the plan is unlimited. */
  remainingAfter: number;
}

/** Strips a `data:` prefix so length is measured on the payload, not the header. */
export function base64Payload(audioBase64: string): string {
  const comma = audioBase64.indexOf(",");
  return comma >= 0 ? audioBase64.slice(comma + 1) : audioBase64;
}

/** `audio/webm;codecs=opus` → `audio/webm`. */
export function normalizeAudioMime(mimeType: string): string {
  return (mimeType || "").split(";")[0].trim().toLowerCase();
}

export function resolveVoiceLimits(
  settings: Record<string, string | undefined>,
  plan: string,
): VoicePlanLimits {
  const read = (key: string, fallback: number): number => {
    const parsed = parseInt(settings[key] ?? "", 10);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const monthly: Record<string, number> = {
    free: read("voice_limit_free", 300),
    pro: read("voice_limit_pro", 1800),
    ultra: read("voice_limit_ultra", 0),
  };
  const perRequest: Record<string, number> = {
    free: read("voice_per_req_free", 60),
    pro: read("voice_per_req_pro", 180),
    ultra: read("voice_per_req_ultra", 300),
  };
  const key = Object.prototype.hasOwnProperty.call(monthly, plan) ? plan : "free";
  return { monthly: monthly[key], perRequest: perRequest[key] };
}

export function checkVoiceIntake(input: VoiceIntakeInput): VoiceIntakeVerdict {
  const payload = base64Payload(input.audioBase64);
  const billableSeconds = Math.max(1, Math.round(input.measuredSeconds ?? 0));
  const unlimited = input.limits.monthly <= 0;
  const remainingAfter = unlimited
    ? -1
    : Math.max(0, input.limits.monthly - input.usedSeconds - billableSeconds);

  const reject = (reason: VoiceRejection, message: string): VoiceIntakeVerdict => ({
    allowed: false,
    reason,
    message,
    billableSeconds,
    remainingAfter,
  });

  if (payload.length > MAX_AUDIO_BASE64_LENGTH) {
    return reject(
      "payload_too_large",
      "التسجيل كبير أوي. سجّل رسالة أقصر (أقل من 10 ميجا).",
    );
  }

  const mime = normalizeAudioMime(input.mimeType);
  if (!ALLOWED_AUDIO_TYPES.has(mime)) {
    return reject(
      "unsupported_media_type",
      "صيغة الملف الصوتي دي مش مدعومة. سجّل من التطبيق أو ابعت ملف M4A أو MP3.",
    );
  }

  if (input.measuredSeconds === null || !(input.measuredSeconds > 0)) {
    return reject("invalid_duration", "مقدرناش نقرا ملف الصوت ده. سجّل تاني.");
  }

  if (billableSeconds > input.limits.perRequest + RECORDER_SLACK_SECONDS) {
    return reject(
      "per_request_limit",
      `التسجيل الواحد في باقتك لحد ${input.limits.perRequest} ثانية. سجّل أقصر.`,
    );
  }

  if (!unlimited && input.usedSeconds >= input.limits.monthly) {
    return reject(
      "monthly_limit_reached",
      "وقت التسجيل بالصوت خلص الشهر ده. تقدر تكتب، والوقت بيتجدد أول الشهر الجاي.",
    );
  }

  if (!unlimited && input.usedSeconds + billableSeconds > input.limits.monthly + RECORDER_SLACK_SECONDS) {
    return reject(
      "monthly_limit_exceeded",
      `فاضلك ${Math.max(0, input.limits.monthly - input.usedSeconds)} ثانية تسجيل بالصوت الشهر ده. سجّل أقصر أو اكتب.`,
    );
  }

  return { allowed: true, billableSeconds, remainingAfter };
}

/** What sending this much sound to a model takes: Google counts 32 tokens a second, and the words come back on top. */
export function speechTokens(seconds: number): { input: number; output: number } {
  return { input: seconds * 32 + 64, output: seconds * 8 + 64 };
}
