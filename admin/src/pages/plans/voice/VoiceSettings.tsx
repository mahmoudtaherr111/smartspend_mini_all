import { GEMINI_TEXT_MODELS, VOICE_ANALYSIS_LEVELS, VOICE_ANALYST_MODELS, VOICE_LIVE_MODELS, VOICE_SESSION_THINKING } from "@contracts/voice-models";
import { Badge } from "@admin/kit/badge";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { Textarea } from "@admin/kit/textarea";
import { trpc } from "@admin/lib/trpc";
import { PlanMatrix, type Props, type Row } from "../PlanMatrix";
import { Field, NumberInput, Panel, Select } from "./fields";
import { MemorySettings } from "./MemorySettings";
import {
  PITCH,
  effectiveSeats,
  seatsFromTpm,
  vocabularyCount,
  withCurrent,
} from "./helpers";
import { PERSONA_IDS, PERSONAS } from "@contracts/personas";

const LIVE: [string, string][] = VOICE_LIVE_MODELS.map((model) => [model.id, model.label]);
const ANALYST: [string, string][] = VOICE_ANALYST_MODELS.map((model) => [model.id, model.label]);
const TEXT: [string, string][] = GEMINI_TEXT_MODELS.map((model) => [model.id, model.label]);

const THINKING_WORDS: Record<(typeof VOICE_SESSION_THINKING)[number], string> = {
  minimal: "أدنى (موصى بيه)",
  low: "قليل",
  medium: "متوسط",
  high: "كتير",
};
const THINKING: [string, string][] = VOICE_SESSION_THINKING.map((level) => [level, THINKING_WORDS[level]]);

const LEVEL_WORDS: Record<(typeof VOICE_ANALYSIS_LEVELS)[number], string> = {
  off: "مقفول (من غير تحليل)",
  low: "خفيف",
  medium: "متوسط",
  high: "عميق",
};
const LEVELS: [string, string][] = VOICE_ANALYSIS_LEVELS.map((level) => [level, LEVEL_WORDS[level]]);

const ALL_ON = { free: true, pro: true, ultra: true };

const ACCESS: Row[] = [
  { kind: "switch", label: "المكالمة متاحة", key: (plan) => `voice_call_enabled_${plan}`, fallback: ALL_ON },
  { kind: "number", label: "دقايق في الشهر", hint: "بتتعد بشهر القاهرة وبترجع أوله. 0 = الباقة مالهاش مكالمات.", key: (plan) => `voice_call_limit_${plan}`, unit: "دقيقة" },
  { kind: "number", label: "أطول مكالمة", hint: "لو فاضل في الشهر أقل منها، المكالمة بتقصر على الباقي.", key: (plan) => `voice_call_duration_${plan}`, unit: "ثانية" },
  { kind: "number", label: "مكالمات في اليوم", hint: "0 = من غير حد.", key: (plan) => `voice_calls_per_day_${plan}`, unit: "مكالمة" },
  { kind: "select", label: "موديل المكالمة", hint: "فاضي = الموديل العام تحت.", key: (plan) => `voice_model_${plan}`, options: [["", "زي الإعداد العام"], ...LIVE] },
];

const CAPS: Row[] = [
  { kind: "number", label: "سقف تكلفة اليوم لكل مستخدم", hint: "بالدولار بسعر جوجل المنشور (الصوت والمحلل والبحث والملخص). بعده المكالمة بتقفل لحد بكره. 0 = من غير سقف.", key: (plan) => `voice_daily_cost_cap_usd_${plan}`, unit: "$", decimal: true },
  { kind: "number", label: "سقف تكلفة الشهر لكل مستخدم", hint: "0 = من غير سقف.", key: (plan) => `voice_monthly_cost_cap_usd_${plan}`, unit: "$", decimal: true },
  { kind: "number", label: "سقف توكنز الشهر لكل مستخدم", hint: "كل التوكنز: صوت داخل وخارج وتفكير. 0 = من غير سقف.", key: (plan) => `voice_monthly_token_cap_${plan}`, unit: "توكن" },
];

const ANALYSIS: Row[] = [
  { kind: "select", label: "أعلى مستوى تحليل", hint: "التحليل العميق بيحصل في المحلل مش في المكالمة نفسها، وتكلفته أعلى كل ما المستوى زاد.", key: (plan) => `voice_analysis_max_level_${plan}`, options: LEVELS },
  { kind: "number", label: "تحليلات في المكالمة الواحدة", key: (plan) => `voice_analyses_per_call_${plan}`, unit: "تحليل" },
  { kind: "number", label: "عمليات بحث في اليوم", hint: "أسعار السوق والبحث في مواقع معينة.", key: (plan) => `voice_searches_per_day_${plan}`, unit: "بحث" },
];

/**
 * The two assistants (decision 0085): each one on or off and the Google voice it speaks with (empty = the voice the
 * owner chose by ear in the lab of 2026-12-20), and whether the call may laugh. Who a user talks to is their own choice;
 * a user whose assistant is off gets the other one.
 */
function PersonaSettings({ formData, updateField }: Props) {
  const catalog = trpc.voice.adminVoices.useQuery(undefined, { staleTime: Number.POSITIVE_INFINITY });
  const voices = catalog.data?.voices ?? [];
  const value = (key: string) => formData[key] ?? "";
  const enabledCount = PERSONA_IDS.filter((id) => value(`persona_${id}_enabled`) !== "false").length;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        {PERSONA_IDS.map((id) => {
          const persona = PERSONAS[id];
          const own = voices.filter((voice) => voice.gender === persona.gender);
          const fallback = voices.find((voice) => voice.id === persona.defaultVoice);
          const options: [string, string][] = [
            ["", `صوت المعمل: ${fallback?.label ?? persona.defaultVoice} (${persona.defaultVoice})`],
            ...own.map((voice): [string, string] => [voice.id, `${voice.label} · ${PITCH[voice.pitch] ?? voice.pitch} · ${voice.id}`]),
          ];
          const on = value(`persona_${id}_enabled`) !== "false";
          return (
            <div key={id} className="space-y-3 rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <span className="text-base font-semibold">{persona.nameAr}</span>
                <Badge variant={on ? "default" : "secondary"}>{on ? "شغال" : "مقفول"}</Badge>
              </div>
              <p className="text-sm text-muted-foreground">{persona.taglineAr}</p>
              <Field label="متاح للمستخدمين" hint={on && enabledCount === 1 ? "ده المساعد الوحيد الشغال؛ لو اتقفل الاتنين بيرجعوا يشتغلوا." : undefined}>
                <Select label={`${persona.nameAr} متاح`} value={on ? "true" : "false"} onChange={(v) => updateField(`persona_${id}_enabled`, v)} options={[["true", "شغال"], ["false", "مقفول"]]} />
              </Field>
              <Field label="الصوت" hint={persona.gender === "female" ? "من أصوات جوجل المصرية الستات." : "من أصوات جوجل المصرية الرجالة."}>
                <Select label={`صوت ${persona.nameAr}`} value={value(`persona_${id}_voice`)} onChange={(v) => updateField(`persona_${id}_voice`, v)} options={withCurrent(options, value(`persona_${id}_voice`))} />
              </Field>
            </div>
          );
        })}
      </div>
      <Field label="الضحكة في المكالمة" hint="مقفولة = بيتشال السطر اللي بيسمح بضحكة صغيرة. في المعمل، لما طلبنا الضحكة صراحة 3 من 4 أصوات قروها كلام، فهي متطلبتش صراحة أبداً.">
        <Select label="الضحكة" value={value("persona_laughter") === "false" ? "false" : "true"} onChange={(v) => updateField("persona_laughter", v)} options={[["true", "مسموحة (ضحكة صغيرة لما المستخدم يضحك أو يفرح)"], ["false", "مقفولة"]]} />
      </Field>
      {catalog.isError && <Button size="sm" variant="outline" onClick={() => catalog.refetch()}>جرّب تاني</Button>}
    </div>
  );
}

/** Calls on free Google projects (decision 0087): the dollar caps and the seats kept for paid plans. */
function FreeProjectCalls({ formData, updateField }: Props) {
  const value = (key: string) => formData[key] ?? "";
  return (
    <Panel title="المكالمات على المشاريع المجانية" note="بتسري على المشاريع اللي نوعها «مجاني» في «مشاريع جوجل»، مش على المشاريع المدفوعة.">
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="حدود التكلفة بالدولار" hint="المشروع المجاني مش بيكلف، فالدقايق وعدد المكالمات هم الحد. التكلفة بالسعر المدفوع بتفضل متسجلة.">
          <Select label="حدود التكلفة" value={value("voice_free_project_cost_caps") === "true" ? "true" : "false"} onChange={(v) => updateField("voice_free_project_cost_caps", v)} options={[["false", "مش بتتطبق (الدقايق بس)"], ["true", "بتتطبق زي المدفوع"]]} />
        </Field>
        <Field label="مين يتكلم على مشروع مش مدفوع" hint="على المشاريع المجانية جوجل ممكن تستخدم اللي بيتقال، وشروطها بتطلب مايتبعتش عليها كلام شخصي. مع «فريق العمل بس»، باقي الناس مكالماتهم على المشاريع المدفوعة، ولو مفيش مشروع مدفوع المكالمة هتترفض.">
          <Select label="مين يتكلم على مشروع مش مدفوع" value={value("voice_free_projects_for") === "staff" ? "staff" : "everyone"} onChange={(v) => updateField("voice_free_projects_for", v)} options={[["everyone", "كل الناس"], ["staff", "فريق العمل بس"]]} />
        </Field>
        <Field label="مفتاح «إعداد الذكاء» على مشروع مدفوع؟" hint="بيتستخدم للمكالمات لما مفيش مشاريع متضافة. لحد ما تأكد، بنعامله كأنه مجاني.">
          <Select label="مفتاح إعداد الذكاء مدفوع" value={value("voice_settings_keys_paid") === "true" ? "true" : "false"} onChange={(v) => updateField("voice_settings_keys_paid", v)} options={[["false", "لأ أو مش عارف"], ["true", "أيوه، عليه فوترة"]]} />
        </Field>
        <Field label="أماكن محجوزة لـ Pro وUltra" hint="المجاني مش بياخد آخر أماكن فاضية بالعدد ده. 0 = من غير حجز.">
          <NumberInput label="أماكن محجوزة" value={value("voice_reserved_paid_seats")} onChange={(v) => updateField("voice_reserved_paid_seats", v)} unit="مكان" />
        </Field>
      </div>
    </Panel>
  );
}

/** Capacity: how many calls at once the project's Google quota carries, worked out from the two token numbers. */
function Capacity({ formData, updateField }: Props) {
  const value = (key: string) => formData[key] ?? "";
  const seats = seatsFromTpm(value("voice_standard_input_tpm"), value("voice_standard_reserved_tpm"));
  const real = effectiveSeats(value("voice_max_concurrent_calls"), seats);
  return (
    <Panel title="السعة" note="لو ضايف مشاريع في «مشاريع جوجل»، السعة هي مجموع أماكنها ومش محتاجة تتظبط من هنا. الأرقام هنا لمفتاح «إعداد الذكاء» بس، لما مفيش مشاريع متضافة.">
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="مكالمات في نفس الوقت على مفتاح «إعداد الذكاء»" hint="0 = من غير حد من هنا."><NumberInput label="مكالمات في نفس الوقت" value={value("voice_max_concurrent_calls")} onChange={(v) => updateField("voice_max_concurrent_calls", v)} /></Field>
        <Field label="مكالمات للمستخدم الواحد في نفس الوقت" hint="بيسري على المشاريع كمان."><NumberInput label="مكالمات للمستخدم الواحد" value={value("voice_max_calls_per_user")} onChange={(v) => updateField("voice_max_calls_per_user", v)} /></Field>
        <div />
        <Field label="توكنز الدخول في الدقيقة للمشروع" hint="من Google AI Studio ← Rate limits، للموديل Live. 0 = من غير حد."><NumberInput label="توكنز الدقيقة" value={value("voice_standard_input_tpm")} onChange={(v) => updateField("voice_standard_input_tpm", v)} unit="توكن/دقيقة" className="w-36" /></Field>
        <Field label="محجوز لكل مكالمة في الدقيقة" hint="تقدير اللي مكالمة واحدة بتاخده من التوكنز في الدقيقة."><NumberInput label="محجوز لكل مكالمة" value={value("voice_standard_reserved_tpm")} onChange={(v) => updateField("voice_standard_reserved_tpm", v)} unit="توكن/دقيقة" className="w-36" /></Field>
        <div className="rounded-lg bg-muted/40 p-3 text-sm" aria-live="polite">
          <div className="text-xs text-muted-foreground">مقاعد مفتاح «إعداد الذكاء»</div>
          <div className="num text-lg font-bold">{seats === null ? "من غير حد" : seats.toLocaleString("en-US")}</div>
          <div className="text-xs text-muted-foreground">السيرفر هيقبل فعليًا: <span className="num font-semibold">{real === null ? "من غير حد" : real.toLocaleString("en-US")}</span></div>
        </div>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        المقاعد = توكنز الدخول في الدقيقة ÷ المحجوز لكل مكالمة × 0.8 (20% بنسيبهم فاضيين أمان)، ونقرّبها لتحت. مثال: 65,000 ÷ 20,000 × 0.8 = مكالمتين. لو المقاعد صفر، مفيش مكالمة هتبدأ.
      </p>
    </Panel>
  );
}

/** Every setting of the live call that saves with the page's save bar: plans, models, voices, speech and capacity. */
export function VoiceSettings({ formData, updateField }: Props) {
  const value = (key: string) => formData[key] ?? "";
  const thinking = value("voice_session_thinking") || "minimal";
  const vocabulary = vocabularyCount(value("voice_vocabulary"));
  return (
    <div className="space-y-4">
      <PlanMatrix formData={formData} updateField={updateField} title="إتاحة المكالمة ووقتها" rows={ACCESS} />
      <PlanMatrix formData={formData} updateField={updateField} title="سقوف التكلفة والتوكنز" note="السقف على المستخدم الواحد. التكلفة محسوبة من توكنز جوجل بسعرها المنشور، فبتبان بالدولار في «التكلفة والمكالمات»." rows={CAPS} />
      <PlanMatrix formData={formData} updateField={updateField} title="التحليل والبحث" rows={ANALYSIS} />

      <Panel title="الموديلات" note="الموديل بيتغير على المكالمات الجديدة بس.">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="موديل المكالمة العام" hint="بيتطبق على أي باقة سايبة «زي الإعداد العام».">
            <Select label="موديل المكالمة العام" value={value("voice_model")} onChange={(v) => updateField("voice_model", v)} options={withCurrent(LIVE, value("voice_model"))} />
          </Field>
          <Field label="تفكير الجلسة (مستوى تفكير موديل المكالمة)">
            <Select label="تفكير الجلسة" value={thinking} onChange={(v) => updateField("voice_session_thinking", v)} options={withCurrent(THINKING, thinking)} />
          </Field>
          <p className={`rounded-lg p-3 text-sm md:col-span-2 ${thinking === "minimal" ? "bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200" : "bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"}`}>
            {thinking === "minimal"
              ? "ده المستوى الموصى بيه. في تجربة 10 ديسمبر على Gemini 4 Live، الأدوات اتنادت صح في 8 من 8 محاولات في حوالي ثانية. التفكير العميق بيحصل في المحلل، وبيتحدد حسب السؤال."
              : "ما تستخدمش المستوى ده دلوقتي: في تجربة 22 ديسمبر على «قليل» المكالمة ما قرتش الحسابات ولا سجلت ولا مرة، وكانت بتقول للمستخدم إن فيه مشكلة فنية. الموصى بيه «أدنى»، والتفكير العميق بيروح للمحلل."}
          </p>
          <Field label="موديل المحلل" hint="اللي بيفكر في الأسئلة الصعبة. لو في مسار ذكاء للمحلل في «إعداد الذكاء» (غرض voice_analyst) فهو اللي بيتغلب على الاختيار ده.">
            <Select label="موديل المحلل" value={value("voice_analyst_model")} onChange={(v) => updateField("voice_analyst_model", v)} options={withCurrent(ANALYST, value("voice_analyst_model"))} />
          </Field>
          <Field label="موديل ملخص ما بعد المكالمة" hint="اللي بيكتب الملخص وإيه اللي يتفتكر بعد ما المكالمة تخلص.">
            <Select label="موديل الملخص" value={value("voice_memory_model")} onChange={(v) => updateField("voice_memory_model", v)} options={withCurrent(TEXT, value("voice_memory_model"))} />
          </Field>
        </div>
      </Panel>

      <Panel title="لوجي وحازم" note="المساعدين (قرار 0085): مين شغال، وكل واحد بيتكلم بأنهي صوت، والضحكة. المستخدم بيختار يكلّم مين، ونفس الاختيار في المكالمة والشات والواتساب.">
        <PersonaSettings formData={formData} updateField={updateField} />
      </Panel>

      <Panel title="الكلام">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="كود اللغة" hint="ar-EG للمصري.">
            <Input aria-label="كود اللغة" dir="ltr" className="w-40" value={value("voice_language_code")} onChange={(e) => updateField("voice_language_code", e.target.value.trim())} />
          </Field>
          <Field label="مدة السكوت اللي بتنهي الدور" hint="بالمللي ثانية، من 300 لـ 2000. أقل = رد أسرع لكن ممكن يقاطع اللي بيفكر.">
            <NumberInput label="مدة السكوت" value={value("voice_silence_ms")} onChange={(v) => updateField("voice_silence_ms", v)} unit="مللي ثانية" />
          </Field>
          <div className="md:col-span-2">
            <Field label="كلمات المفروض الموديل يتوقعها" hint={`كلمة في كل سطر أو بفاصلة: أسماء بنوك ومحافظ وأرقام بالعامية. دلوقتي ${vocabulary.toLocaleString("en-US")} كلمة.`}>
              <Textarea aria-label="المفردات" rows={4} value={value("voice_vocabulary")} onChange={(e) => updateField("voice_vocabulary", e.target.value)} />
            </Field>
          </div>
        </div>
      </Panel>

      <Capacity formData={formData} updateField={updateField} />
      <FreeProjectCalls formData={formData} updateField={updateField} />

      <MemorySettings formData={formData} updateField={updateField} />
    </div>
  );
}
