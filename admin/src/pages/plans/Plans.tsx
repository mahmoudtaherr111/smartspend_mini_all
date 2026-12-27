import { useSearchParams } from "react-router-dom";
import { PLAN_FEATURE_DEFAULTS, PLAN_FEATURE_LABELS, planFeatureKey, type PlanFeature } from "@contracts/plan-features";
import { Button } from "@admin/kit/button";
import { trpc } from "@admin/lib/trpc";
import { SettingsEditor } from "../../ui/SettingsEditor";
import { PageHeader } from "../../ui/states";
import { PLAN } from "../../ui/words";
import { PlanMatrix, type Row } from "./PlanMatrix";
import { RecordingReach } from "./RecordingReach";
import { MarketData } from "./MarketData";
import { VoiceCall } from "./VoiceCall";
import { AgentChat } from "./AgentChat";

const ALL_ON = { free: true, pro: true, ultra: true };

const FEATURE_HINTS: Record<PlanFeature, string> = {
  receipts: "يصوّر الفاتورة والذكاء الاصطناعي يقراها.",
  business: "دفتر منفصل لشغله، بأرباحه ومصاريفه.",
  pro_report: "تقرير شهري مفصّل يتطبع أو يتبعت.",
  goal_analysis: "الذكاء الاصطناعي يقول الهدف ممكن في قد إيه وإزاي.",
  whatsapp_report: "ملخص الشهر على واتساب أول كل شهر، لو المستخدم سايبه شغال.",
  commitments: "الأقساط والفواتير والمدارس والديون والجمعيات، وربط الدفع بيها من التسجيل العادي.",
  commitment_reminders: "إشعار قبل الميعاد ويومه ولو اتأخر.",
  commitment_whatsapp: "نفس التذكيرات على واتساب، لو الأدمن شغّلها من «الالتزامات» والمستخدم وافق.",
  commitment_capture_link: "دفعة جاية من رسالة بنك أو محفظة تتربط بالقسط بتاعها.",
  ads: "إظهار الكروت الدعائية لمستخدمي الباقة؛ اقفلها لإلغاء الإعلانات تمامًا.",
  whatsapp_chat: "المساعد يرد على رسايل الواتساب ويسجل المصاريف منها، بعد ما المستخدم يربط رقمه من التطبيق.",
  whatsapp_voice_notes: "الفويس نوت على الواتساب بتتحول لكلام وتتسجل أو تتجاوب، من نفس رصيد الصوت بتاع الباقة.",
};

const makeFeatures = (counts?: { free: number; pro: number; ultra: number }): Row[] => [
  {
    kind: "switch",
    label: "فهم الجمل بالذكاء الاصطناعي",
    hint: "لو اتقفل، التسجيل الذكي بالجملة (كتابة وصوت) بيقف للباقة دي. التسجيل اليدوي والفواتير بيفضلوا شغالين.",
    key: (plan) => `${plan}_ai_parse`,
    fallback: ALL_ON,
    confirmOff: (plan) => {
      const affected = counts?.[plan];
      return {
        title: `تقفل التسجيل الذكي لباقة ${PLAN[plan]}؟`,
        body: (
          <p>
            {affected !== undefined
              ? `كل حسابات ${PLAN[plan]} (${affected.toLocaleString("en-US")} حساب) مش هتقدر تسجل جمل بالكتابة أو الصوت لحد ما تشغّله تاني. `
              : `كل حسابات ${PLAN[plan]} مش هتقدر تسجل جمل بالكتابة أو الصوت لحد ما تشغّله تاني. `}
            التسجيل اليدوي والفواتير بيفضلوا شغالين.
          </p>
        ),
      };
    },
  },
  {
    kind: "switch",
    label: "التحليل الشهري بالذكاء الاصطناعي",
    hint: "لو اتقفل، التقرير الشهري بالذكاء الاصطناعي بيقف للباقة دي. مقارنة الشهور والملخص السنوي بيفضلوا شغالين من غير ذكاء.",
    key: (plan) => `${plan}_ai_analysis`,
    fallback: ALL_ON,
  },
  { kind: "switch", label: "الشات", key: (plan) => `chatbot_enabled_${plan}`, fallback: ALL_ON },
  ...(Object.keys(PLAN_FEATURE_DEFAULTS) as PlanFeature[]).map((feature): Row => ({
    kind: "switch",
    label: PLAN_FEATURE_LABELS[feature],
    hint: FEATURE_HINTS[feature],
    key: (plan) => planFeatureKey(feature, plan),
    fallback: PLAN_FEATURE_DEFAULTS[feature],
  })),
];

const AI_LIMITS: Row[] = [
  { kind: "number", label: "توكنز الذكاء في الشهر", hint: "الإيصالات والأهداف والتقارير والنشاط التجاري مع بعض، ويتجدد أول كل شهر بتوقيت القاهرة. المساعد (شات وواتساب) والتسجيل الذكي ورسايل البنوك والمكالمة ليهم حدودهم.", key: (plan) => `${plan}_token_limit`, unit: "توكن" },
  { kind: "number", label: "جمل بتتفهم بالذكاء في اليوم", hint: "0 = من غير حد في اليوم.", key: (plan) => `${plan}_daily_limit`, unit: "جملة" },
  { kind: "number", label: "تسجيلات ذكية في الشهر", hint: "الكتابة والصوت والتسجيل من الشات. 0 = من غير حد.", key: (plan) => `recording_monthly_request_limit_${plan}`, unit: "تسجيل" },
  { kind: "number", label: "توكنز التسجيل الذكي في الشهر", hint: "بما فيها قراءة التسجيل وتحويل الصوت لكلام، والتوكنز اللي اتقرت من الكاش بتتحسب بالنسبة اللي في «إعدادات الفهم». 0 = التسجيل الذكي مقفول.", key: (plan) => `recording_monthly_token_limit_${plan}`, unit: "توكن" },
  { kind: "number", label: "أطول رد في فهم الجملة", key: (plan) => `${plan}_max_per_request`, unit: "توكن" },
  { kind: "number", label: "طلبات ذكاء في الدقيقة", hint: "حماية من حد بيبعت طلبات ورا بعض.", key: (plan) => `burst_limit_per_minute_${plan}`, unit: "طلب" },
  { kind: "number", label: "رسايل الشات في اليوم", hint: "0 = من غير حد.", key: (plan) => `chatbot_daily_limit_${plan}`, unit: "رسالة" },
  { kind: "number", label: "أطول رد في الشات", hint: "ده السقف الفعلي للرد، لحد 1,200 توكن (سقف الأمان). 0 = حد الباقة الافتراضي.", key: (plan) => `chatbot_max_tokens_${plan}`, unit: "توكن" },
  { kind: "number", label: "سقف تكلفة المساعد في الشهر", hint: "تكلفة الذكاء الاصطناعي للشات والواتساب مع بعض في الشهر بتوقيت القاهرة، من سجل التكلفة. لما يخلص المساعد بيقول إمتى هيرجع. 0 = من غير سقف.", key: (plan) => `agent_monthly_budget_egp_${plan}`, unit: "جنيه" },
  { kind: "number", label: "رسايل الواتساب في اليوم", hint: "كل رد على الواتساب بفلوس بعد أول 1,000 رسالة في الشهر للرقم. 0 = من غير حد.", key: (plan) => `whatsapp_daily_messages_${plan}`, unit: "رسالة" },
  { kind: "number", label: "أطول رد في قراية الفاتورة", hint: "0 = الميزة مقفولة.", key: (plan) => `image_max_tokens_${plan}`, unit: "توكن" },
  { kind: "number", label: "أطول رد في تحليل الهدف", key: (plan) => `goal_max_tokens_${plan}`, unit: "توكن" },
  { kind: "number", label: "أطول رد في اقتراحات البيزنس", key: (plan) => `business_max_tokens_${plan}`, unit: "توكن" },
];

const OTHER_LIMITS: Row[] = [
  { kind: "number", label: "ثواني التسجيل الصوتي في الشهر", hint: "المصاريف اللي بتتقال بالصوت. 0 = من غير حد.", key: (plan) => `voice_limit_${plan}`, unit: "ثانية" },
  { kind: "number", label: "أطول تسجيل صوتي", key: (plan) => `voice_per_req_${plan}`, unit: "ثانية" },
  { kind: "number", label: "أيام الانتظار بين تحليلين شهريين", hint: "0 = من غير انتظار.", key: (plan) => `report_limit_${plan}`, unit: "يوم" },
  { kind: "number", label: "طول التحليل الشهري", hint: "بيقلل الطول بس: أقصى حاجة 130 أو 200 أو 250 كلمة حسب «التحليل الشهري: الطول» في كل الإعدادات.", key: (plan) => `report_words_${plan}`, unit: "كلمة" },
  { kind: "number", label: "أقصى توكنز للتحليل الشهري", key: (plan) => `report_max_tokens_${plan}`, unit: "توكن" },
  { kind: "number", label: "فئات فرعية في التحليل", hint: "أقصى حاجة 8، والرقم الأكبر بيتحسب 8.", key: (plan) => `report_subcats_${plan}`, unit: "فئة" },
  { kind: "number", label: "أكبر مصاريف بالاسم في التحليل", hint: "أقصى حاجة 4، والرقم الأكبر بيتحسب 4.", key: (plan) => `report_top_items_${plan}`, unit: "عملية", plans: ["pro", "ultra"] },
  { kind: "number", label: "أهداف شغالة في نفس الوقت", hint: "0 = من غير حد.", key: (plan) => `goals_active_limit_${plan}`, unit: "هدف" },
  { kind: "number", label: "عمليات تتسجل من غير نت", hint: "تستنى على الموبايل لحد ما النت يرجع.", key: (plan) => `offline_limit_${plan}`, unit: "عملية" },
  { kind: "number", label: "عمليات من رسايل البنك في الشهر", hint: "بعدها بتتعلق وتتسجل لو اشترك. 0 = من غير حد.", key: (plan) => `capture_monthly_limit_${plan}`, unit: "عملية" },
  { kind: "number", label: "موبايلات بتبعت رسايل البنك", hint: "لكل مستخدم في نفس الوقت.", key: (plan) => `capture_devices_${plan}`, unit: "موبايل" },
  { kind: "number", label: "التزامات شغالة في نفس الوقت", hint: "أقساط وفواتير وديون وجمعيات. 0 = من غير حد.", key: (plan) => `commitments_active_limit_${plan}`, unit: "التزام" },
];

const TABS = [
  { id: "features", label: "المميزات" },
  { id: "limits", label: "الحدود" },
  { id: "voice", label: "المكالمة الصوتية" },
  { id: "agent", label: "المساعد والواتساب" },
  { id: "market", label: "السوق" },
] as const;

/** What each plan may do and how much of it: one table per kind of setting, saved with the save bar. */
export function Plans() {
  // «?tab=voice» opens the call tab, as the person page links to it.
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab");
  const open = TABS.find((tab) => tab.id === asked)?.id ?? "features";
  const setOpen = (id: (typeof TABS)[number]["id"]) => setParams({ tab: id }, { replace: true });
  const planCounts = trpc.adminConsole.planCounts.useQuery(undefined, { enabled: open === "features", staleTime: 60_000 });
  const features = makeFeatures(planCounts.data);
  return (
    <div>
      <PageHeader
        title="الباقات والحدود"
        description="كل باقة بتعمل إيه وقد إيه. التغيير بيوصل للتطبيق خلال دقايق، ومش محتاج نسخة جديدة. الأسعار نفسها في المتاجر."
      />
      <div className="mb-4 flex flex-wrap gap-2" role="tablist">
        {TABS.map((tab) => (
          <Button key={tab.id} size="sm" role="tab" aria-selected={open === tab.id} variant={open === tab.id ? "default" : "outline"} onClick={() => setOpen(tab.id)}>
            {tab.label}
          </Button>
        ))}
      </div>
      <SettingsEditor>
        {(props) => (
          <div className="space-y-4">
            {open === "features" && <PlanMatrix {...props} title="مميزات كل باقة" rows={features} note="الميزة المقفولة بتختفي من التطبيق أو بتطلب الترقية." />}
            {open === "limits" && (
              <>
                <PlanMatrix {...props} title="حدود الذكاء الاصطناعي" rows={AI_LIMITS} note="القاعدة في كل الحدود: في العدد (طلبات، رسايل، تسجيلات) 0 = من غير حد، وفي طول الرد أو الميزة 0 = مقفولة. الكلام العربي بياخد توكنز أكتر من الإنجليزي: الكلمة حوالي 3 توكنز بتقدير التطبيق." />
                <RecordingReach formData={props.formData} />
                <PlanMatrix {...props} title="حدود تانية" rows={OTHER_LIMITS} />
              </>
            )}
            {open === "voice" && <VoiceCall {...props} />}
            {open === "agent" && <AgentChat {...props} />}
            {open === "market" && <MarketData {...props} />}
          </div>
        )}
      </SettingsEditor>
    </div>
  );
}
