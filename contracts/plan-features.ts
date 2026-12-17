/**
 * What each plan may do, as settings the admin edits — one definition for the registry,
 * the server gates and the admin console.
 *
 * Before this file, several plan decisions lived in code: receipts, business mode, the
 * printable Pro report and the goal analysis were hard-wired to Pro and Ultra, the free
 * plan's three active goals and the per-minute burst guard were constants, and only Pro
 * users received the WhatsApp report. The defaults below are exactly those old values,
 * so adding the settings changes nothing until an admin changes one.
 */

export type PlanId = "free" | "pro" | "ultra";
export const PLAN_IDS: readonly PlanId[] = ["free", "pro", "ultra"];

export type PlanFeature =
  | "business"
  | "receipts"
  | "pro_report"
  | "goal_analysis"
  | "whatsapp_report"
  | "commitments"
  | "commitment_reminders"
  | "commitment_whatsapp"
  | "commitment_capture_link"
  | "ads"
  | "whatsapp_chat"
  | "whatsapp_voice_notes";

/** On/off per plan. Setting key: `feature_<feature>_<plan>`, value "true" or "false". */
export const PLAN_FEATURE_DEFAULTS: Record<PlanFeature, Record<PlanId, boolean>> = {
  business: { free: false, pro: true, ultra: true },
  receipts: { free: false, pro: true, ultra: true },
  pro_report: { free: false, pro: true, ultra: true },
  goal_analysis: { free: false, pro: true, ultra: true },
  // Ultra was once left out by the job's query, not by a decision: the dearer plan includes it too.
  whatsapp_report: { free: false, pro: true, ultra: true },
  // The commitments ecosystem (docs/decisions/0051-commitments-ecosystem.md): everything for every plan, except
  // WhatsApp reminders, which cost a message each.
  commitments: { free: true, pro: true, ultra: true },
  commitment_reminders: { free: true, pro: true, ultra: true },
  commitment_whatsapp: { free: false, pro: true, ultra: true },
  commitment_capture_link: { free: true, pro: true, ultra: true },
  ads: { free: true, pro: false, ultra: false },
  // The assistant on WhatsApp (decision 0078): every plan, with its daily messages below; voice notes too. A receipt
  // photo follows `receipts`.
  whatsapp_chat: { free: true, pro: true, ultra: true },
  whatsapp_voice_notes: { free: true, pro: true, ultra: true },
};

/** Numbers per plan that had no setting. Setting key: `<name>_<plan>`. 0 means no limit. */
export const PLAN_NUMBER_DEFAULTS = {
  goals_active_limit: { free: 3, pro: 0, ultra: 0 },
  burst_limit_per_minute: { free: 20, pro: 60, ultra: 100 },
  chatbot_daily_limit: { free: 20, pro: 200, ultra: 999999 },
  // What a chat reply really took before the console's value became the cap (the cost policy's 350/600/900).
  chatbot_max_tokens: { free: 350, pro: 600, ultra: 900 },
  image_max_tokens: { free: 0, pro: 2500, ultra: 3500 },
  goal_max_tokens: { free: 300, pro: 1800, ultra: 3500 },
  business_max_tokens: { free: 1024, pro: 2048, ultra: 4096 },
  offline_limit: { free: 3, pro: 30, ultra: 30 },
  // New payments recorded from bank messages in a Cairo month (decision 0028); over it they are held until an upgrade.
  capture_monthly_limit: { free: 50, pro: 0, ultra: 0 },
  // Phones one user may send captured messages from at a time (decision 0033).
  capture_devices: { free: 2, pro: 5, ultra: 5 },
  // Active commitments (installments, bills, debts, gam3eyas) one user may keep (decision 0051).
  commitments_active_limit: { free: 0, pro: 0, ultra: 0 },
  // The assistant's AI spend a Cairo month may reach (chat and WhatsApp, in whole pounds; decision 0077). Over it the
  // assistant still answers what needs no model (receipts, buttons) and says when it is back.
  agent_monthly_budget_egp: { free: 3, pro: 35, ultra: 70 },
  // Messages a person may send the assistant on WhatsApp in a Cairo day (decision 0078); every reply costs a message.
  whatsapp_daily_messages: { free: 15, pro: 100, ultra: 200 },
} as const satisfies Record<string, Record<PlanId, number>>;

export type PlanNumber = keyof typeof PLAN_NUMBER_DEFAULTS;

export function asPlanId(plan: string | null | undefined): PlanId {
  return plan === "pro" || plan === "ultra" ? plan : "free";
}

export function planFeatureKey(feature: PlanFeature, plan: PlanId): string {
  return `feature_${feature}_${plan}`;
}

export function planNumberKey(name: PlanNumber, plan: PlanId): string {
  return `${name}_${plan}`;
}

export function isPlanFeatureEnabled(
  settings: Record<string, string | undefined>,
  plan: string | null | undefined,
  feature: PlanFeature,
): boolean {
  const id = asPlanId(plan);
  const raw = settings[planFeatureKey(feature, id)];
  if (raw === "true") return true;
  if (raw === "false") return false;
  return PLAN_FEATURE_DEFAULTS[feature][id];
}

export function planNumber(
  settings: Record<string, string | undefined>,
  plan: string | null | undefined,
  name: PlanNumber,
): number {
  const id = asPlanId(plan);
  const parsed = Number.parseInt(String(settings[planNumberKey(name, id)] ?? ""), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : PLAN_NUMBER_DEFAULTS[name][id];
}

/** Registry rows for every key above, with the defaults as strings. */
export function planSettingDefinitions(): Array<{ key: string; default: string }> {
  const rows: Array<{ key: string; default: string }> = [];
  for (const feature of Object.keys(PLAN_FEATURE_DEFAULTS) as PlanFeature[]) {
    for (const plan of PLAN_IDS) {
      rows.push({ key: planFeatureKey(feature, plan), default: String(PLAN_FEATURE_DEFAULTS[feature][plan]) });
    }
  }
  for (const name of Object.keys(PLAN_NUMBER_DEFAULTS) as PlanNumber[]) {
    for (const plan of PLAN_IDS) {
      rows.push({ key: planNumberKey(name, plan), default: String(PLAN_NUMBER_DEFAULTS[name][plan]) });
    }
  }
  return rows;
}

/** Arabic labels the console and the plans page share. */
export const PLAN_FEATURE_LABELS: Record<PlanFeature, string> = {
  business: "وضع البيزنس",
  receipts: "قراءة الإيصالات بالصور",
  pro_report: "تقرير Pro للطباعة",
  goal_analysis: "تحليل الأهداف بالذكاء الاصطناعي",
  whatsapp_report: "التقرير الشهري على واتساب",
  commitments: "الالتزامات والأقساط والديون",
  commitment_reminders: "تذكير الالتزامات بالإشعارات",
  commitment_whatsapp: "تذكير الالتزامات على واتساب",
  commitment_capture_link: "ربط رسايل البنوك بالالتزامات",
  ads: "عرض الإعلانات داخل التطبيق",
  whatsapp_chat: "المساعد على واتساب",
  whatsapp_voice_notes: "الفويس نوت على واتساب",
};
