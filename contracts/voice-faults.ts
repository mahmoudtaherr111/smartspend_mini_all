/**
 * What can go wrong between a call and the Google project it runs on (decision 0089): one code per kind, counted in
 * `voice_line_stats` as `fault:<code>`, and the words the admin reads for it in the alert and on the projects page.
 */
export const VOICE_FAULTS = {
  key: {
    title: "المفتاح مرفوض",
    meaning: "جوجل رفضت المفتاح نفسه: غلط، أو اتمسح، أو المشروع اتوقف.",
    action: "غيّر المفتاح، أو جرّبه من «مشاريع جوجل». المشروع مش هياخد مكالمات لحد ما المفتاح يشتغل.",
  },
  key_unreadable: {
    title: "المفتاح مش بيتفتح",
    meaning: "المفتاح المتخزن اتشفر بسر مختلف عن سر السيرفر الحالي.",
    action: "دخّل المفتاح تاني من «عدّل».",
  },
  quota_sessions: {
    title: "مكالمات مفتوحة أكتر من المسموح",
    meaning: "جوجل بتسمح بعدد مكالمات مفتوحة على المشروع، والعدد ده اتملى.",
    action: "لو بيتكرر، قلّل «أقصى مكالمات» للمشروع ده أو ضيف مشروع جديد.",
  },
  quota_tokens: {
    title: "توكنز الدقيقة خلصت",
    meaning: "المكالمات على المشروع بعتت أكتر من حد التوكنز في الدقيقة.",
    action: "لو بيتكرر، قلّل «أقصى مكالمات» للمشروع ده أو ضيف مشروع جديد.",
  },
  quota_other: {
    title: "الحصة خلصت من غير ضغط مننا",
    meaning: "جوجل قالت الحصة خلصت، والمكالمات اللي عليه أقل من الحد.",
    action: "غالبًا المفتاح مستخدم في حاجة تانية، أو من نفس مشروع جوجل بتاع مفتاح تاني عندك، أو حصة اليوم خلصت. راجع Rate limits في AI Studio.",
  },
  timeout: {
    title: "جوجل ما ردتش في الوقت",
    meaning: "فتحنا الخط وجوجل اتأخرت في الرد.",
    action: "لو على مفتاح واحد، جرّبه. لو على كذا مفتاح، يبقى جوجل أو نت السيرفر بطيء.",
  },
  network: {
    title: "الاتصال بجوجل قطع",
    meaning: "السيرفر ماقدرش يوصل لجوجل، أو الخط قطع في نص المكالمة وما رجعش.",
    action: "لو بيتكرر على كل المفاتيح، راجع نت السيرفر.",
  },
  provider_down: {
    title: "عطل عند جوجل",
    meaning: "جوجل ردت بخطأ من عندها.",
    action: "مفيش حاجة تتعمل في المفتاح. استنى، ولو طوّل شوف صفحة حالة خدمات جوجل.",
  },
  rejected: {
    title: "جوجل رفضت تفتح المكالمة",
    meaning: "المفتاح مقروء، بس المشروع أو الموديل مش مسموح بيه.",
    action: "لو على مفتاح واحد، اتأكد إن مشروعه مسموحله بموديل المكالمة. لو على كل المفاتيح، راجع اسم الموديل في «الإعدادات والحدود».",
  },
  no_key: {
    title: "مفيش مفتاح",
    meaning: "المكالمة بدأت ومفيش مفتاح تشتغل بيه.",
    action: "ضيف مشروع بمفتاحه من «مشاريع جوجل».",
  },
  other: {
    title: "عطل مش معروف",
    meaning: "المكالمة ما فتحتش لسبب مش متسجل عندنا.",
    action: "جرّب المفتاح من «مشاريع جوجل».",
  },
} as const;

export type VoiceFaultCode = keyof typeof VOICE_FAULTS;

export const isVoiceFaultCode = (code: string): code is VoiceFaultCode => Object.hasOwn(VOICE_FAULTS, code);

/** The kind behind the engine's short reason (`setup_timeout`, `http_503`, `closed_before_setup_1008`…). A quota refusal needs the project's load too. */
export function faultFromReason(reason: string): VoiceFaultCode {
  if (reason === "provider_quota") return "quota_other";
  if (reason === "provider_key") return "key";
  if (reason === "voice_engine_no_key") return "no_key";
  if (/timeout/.test(reason)) return "timeout";
  if (/transport_error|connection_closed|go_away|closed(_before_setup)?_(1005|1006)$/.test(reason)) return "network";
  if (/http_5\d\d|closed(_before_setup)?_(1011|1012|1013|1014)$/.test(reason)) return "provider_down";
  if (/http_4\d\d|provider_error|closed(_before_setup)?_\d+$/.test(reason)) return "rejected";
  return "other";
}
