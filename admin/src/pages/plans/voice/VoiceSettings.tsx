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
  GENDER,
  PITCH,
  addVoice,
  effectiveSeats,
  joinVoices,
  makeDefaultVoice,
  parseList,
  removeVoice,
  seatsFromTpm,
  vocabularyCount,
  withCurrent,
} from "./helpers";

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

/** The voices the app offers: the first is the default; every voice shows its gender and pitch. */
function VoicePicker({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const catalog = trpc.voice.adminVoices.useQuery(undefined, { staleTime: Number.POSITIVE_INFINITY });
  const chosen = parseList(value);
  const voices = catalog.data?.voices ?? [];
  const byId = new Map(voices.map((voice) => [voice.id, voice]));
  const free = voices.filter((voice) => !chosen.includes(voice.id));
  const set = (ids: string[]) => onChange(joinVoices(ids));

  return (
    <div className="space-y-3">
      {chosen.length === 0 ? (
        <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">مفيش صوت متحدد، والتطبيق هيستخدم صوت احتياطي. ضيف صوت واحد على الأقل.</p>
      ) : (
        <ol className="divide-y rounded-lg border">
          {chosen.map((id, index) => {
            const voice = byId.get(id);
            return (
              <li key={id} className="flex flex-wrap items-center gap-2 p-2 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">
                    {voice?.label ?? id} {index === 0 && <Badge className="ms-1">الافتراضي</Badge>}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {voice ? `${GENDER[voice.gender] ?? voice.gender} · صوت ${PITCH[voice.pitch] ?? voice.pitch}` : "مش في قايمة جوجل المعروفة"} · <span dir="ltr">{id}</span>
                  </div>
                </div>
                {index > 0 && <Button size="sm" variant="outline" onClick={() => set(makeDefaultVoice(chosen, id))}>خليه الافتراضي</Button>}
                <Button size="sm" variant="ghost" aria-label={`شيل ${voice?.label ?? id}`} onClick={() => set(removeVoice(chosen, id))}>شيل</Button>
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="ضيف صوت" className="h-9 min-w-56 flex-1 rounded-md border bg-background px-2 text-sm" value="" onChange={(e) => e.target.value && set(addVoice(chosen, e.target.value))} disabled={!free.length}>
          <option value="">{catalog.isLoading ? "بيحمّل الأصوات…" : free.length ? "ضيف صوت…" : "كل الأصوات مضافة"}</option>
          {(["female", "male", "neutral"] as const).map((gender) => {
            const group = free.filter((voice) => voice.gender === gender);
            return group.length ? (
              <optgroup key={gender} label={GENDER[gender]}>
                {group.map((voice) => <option key={voice.id} value={voice.id}>{`${voice.label} · ${PITCH[voice.pitch] ?? voice.pitch} · ${voice.id}`}</option>)}
              </optgroup>
            ) : null;
          })}
        </select>
        {catalog.isError && <Button size="sm" variant="outline" onClick={() => catalog.refetch()}>جرّب تاني</Button>}
      </div>
      <p className="text-xs text-muted-foreground">
        الأول في القايمة هو اللي بياخده أي مستخدم جديد، والباقي بيختار منهم. المساعد بيتكلم عن نفسه بجنس الصوت (فاهمة أو فاهم). الأفضل 4 لـ 6 أصوات متنوعة.
      </p>
    </div>
  );
}

/** Capacity: how many calls at once the project's Google quota carries, worked out from the two token numbers. */
function Capacity({ formData, updateField }: Props) {
  const value = (key: string) => formData[key] ?? "";
  const seats = seatsFromTpm(value("voice_standard_input_tpm"), value("voice_standard_reserved_tpm"));
  const real = effectiveSeats(value("voice_max_concurrent_calls"), seats);
  return (
    <Panel title="السعة" note="كام مكالمة تشتغل مع بعض قبل ما الجديدة تتقال لها «مشغول».">
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="مكالمات في نفس الوقت (كل السيرفرات)" hint="0 = من غير حد من هنا، والحد الوحيد هو توكنز جوجل."><NumberInput label="مكالمات في نفس الوقت" value={value("voice_max_concurrent_calls")} onChange={(v) => updateField("voice_max_concurrent_calls", v)} /></Field>
        <Field label="مكالمات للمستخدم الواحد في نفس الوقت"><NumberInput label="مكالمات للمستخدم الواحد" value={value("voice_max_calls_per_user")} onChange={(v) => updateField("voice_max_calls_per_user", v)} /></Field>
        <div />
        <Field label="توكنز الدخول في الدقيقة للمشروع" hint="من Google AI Studio ← Rate limits، للموديل Live. 0 = من غير حد."><NumberInput label="توكنز الدقيقة" value={value("voice_standard_input_tpm")} onChange={(v) => updateField("voice_standard_input_tpm", v)} unit="توكن/دقيقة" className="w-36" /></Field>
        <Field label="محجوز لكل مكالمة في الدقيقة" hint="تقدير اللي مكالمة واحدة بتاخده من التوكنز في الدقيقة."><NumberInput label="محجوز لكل مكالمة" value={value("voice_standard_reserved_tpm")} onChange={(v) => updateField("voice_standard_reserved_tpm", v)} unit="توكن/دقيقة" className="w-36" /></Field>
        <div className="rounded-lg bg-muted/40 p-3 text-sm" aria-live="polite">
          <div className="text-xs text-muted-foreground">المقاعد (حسب جوجل)</div>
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
              : "المستوى ده أبطأ وأقل ثباتًا في الأدوات: في نفس التجربة على «قليل» الأدوات اتنادت في 3 من 8 محاولات بس، وفي حوالي 15 ثانية. الموصى بيه «أدنى»، والتفكير العميق بيروح للمحلل."}
          </p>
          <Field label="موديل المحلل" hint="اللي بيفكر في الأسئلة الصعبة. لو في مسار ذكاء للمحلل في «إعداد الذكاء» (غرض voice_analyst) فهو اللي بيتغلب على الاختيار ده.">
            <Select label="موديل المحلل" value={value("voice_analyst_model")} onChange={(v) => updateField("voice_analyst_model", v)} options={withCurrent(ANALYST, value("voice_analyst_model"))} />
          </Field>
          <Field label="موديل ملخص ما بعد المكالمة" hint="اللي بيكتب الملخص وإيه اللي يتفتكر بعد ما المكالمة تخلص.">
            <Select label="موديل الملخص" value={value("voice_memory_model")} onChange={(v) => updateField("voice_memory_model", v)} options={withCurrent(TEXT, value("voice_memory_model"))} />
          </Field>
        </div>
      </Panel>

      <Panel title="الأصوات" note="أصوات جوجل المصرية اللي التطبيق بيعرضها للمستخدم.">
        <VoicePicker value={value("voice_voices")} onChange={(v) => updateField("voice_voices", v)} />
      </Panel>

      <Panel title="الكلام">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="كود اللغة" hint="ar-EG للمصري.">
            <Input aria-label="كود اللغة" dir="ltr" className="w-40" value={value("voice_language_code")} onChange={(e) => updateField("voice_language_code", e.target.value.trim())} />
          </Field>
          <Field label="مدة السكوت اللي بتنهي الدور" hint="بالمللي ثانية، من 300 لـ 2000. أقل = رد أسرع لكن ممكن يقاطع اللي بيفكر.">
            <NumberInput label="مدة السكوت" value={value("voice_silence_ms")} onChange={(v) => updateField("voice_silence_ms", v)} unit="مللي ثانية" />
          </Field>
          <Field label="تجديد الجلسة بعد صوت قديم قده" hint="لما الصوت القديم في سياق المكالمة يوصل للرقم ده (حوالي 25 توكن في الثانية)، المكالمة بتنقل في لحظة هدوء لجلسة جديدة فيها الكلام مكتوب بدل الصوت، فتكلفة كل رد تقل. 0 = مقفول. جرّب 1500 وقارن التكلفة والجودة قبل ما تسيبه.">
            <NumberInput label="تجديد الجلسة" value={value("voice_context_renewal_audio_tokens")} onChange={(v) => updateField("voice_context_renewal_audio_tokens", v)} unit="توكن صوت" />
          </Field>
          <div className="md:col-span-2">
            <Field label="كلمات المفروض الموديل يتوقعها" hint={`كلمة في كل سطر أو بفاصلة: أسماء بنوك ومحافظ وأرقام بالعامية. دلوقتي ${vocabulary.toLocaleString("en-US")} كلمة.`}>
              <Textarea aria-label="المفردات" rows={4} value={value("voice_vocabulary")} onChange={(e) => updateField("voice_vocabulary", e.target.value)} />
            </Field>
          </div>
        </div>
      </Panel>

      <Capacity formData={formData} updateField={updateField} />

      <MemorySettings formData={formData} updateField={updateField} />
    </div>
  );
}
