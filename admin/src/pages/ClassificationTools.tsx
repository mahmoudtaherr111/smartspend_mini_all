import { useState } from "react";
import { AI_CONSENT_TEXT_VERSION } from "@contracts/ai-consent";
import { CATEGORIES } from "@contracts/categories";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { Switch } from "@admin/kit/switch";
import { trpc } from "@admin/lib/trpc";
import { aiConsentText } from "../ui/ai-consent-text";
import { DECISION, PARSED_BY } from "../ui/ai-words";
import { SettingsEditor } from "../ui/SettingsEditor";
import { LoadError, Loading } from "../ui/states";
import { count, word } from "../ui/words";

const categoryName = (categoryId?: string, subId?: string) => {
  const category = CATEGORIES.find((item) => item.id === categoryId);
  const sub = category?.subcategories.find((item) => item.id === subId);
  return [category?.name_ar ?? categoryId, sub?.name_ar ?? subId].filter(Boolean).join(" / ");
};

const UNDERSTANDING_COUNTS = [
  ["total", "القراءات"],
  ["autoSave", "قرار حفظ تلقائي"],
  ["review", "قرار مراجعة"],
  ["clarify", "طلب توضيح"],
  ["linked", "ليها عملية في الدفتر"],
  ["corrected", "اتعدلت فئتها"],
  ["changed", "اتحفظت لوحدها واتعدّلت أو اتمسحت خلال يوم"],
] as const;

export function UnderstandingQuality({ days }: { days: number }) {
  const quality = trpc.adminConsole.understandingQuality.useQuery({ days });
  const data = quality.data;
  return (
    <section className="mb-4 rounded-xl border p-4" aria-labelledby="understanding-quality">
      <h2 id="understanding-quality" className="font-bold">نتائج محرك الفهم الجديد</h2>
      {quality.isLoading ? <Loading /> : !data ? (
        <LoadError message="ماقدرناش نجيب نتائج محرك الفهم." onRetry={() => quality.refetch()} />
      ) : data.groups.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">مفيش قراءات للمحرك الجديد في الفترة دي.</p>
      ) : (
        <>
          <dl className="my-3 grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-7">
            {UNDERSTANDING_COUNTS.map(([key, label]) => (
              <div key={key} className="rounded-lg bg-muted/40 p-3">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="num mt-1 text-lg font-bold">{count(data.totals[key])}</dd>
              </div>
            ))}
          </dl>
          <p className="mb-3 text-xs text-muted-foreground">الربط والتعديلات محسوبين على القراءات اللي ليها عمليات لسه موجودة في الدفتر.</p>
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm" aria-label="نتائج الفهم حسب الإصدار والموديل">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="px-2 py-2 text-start" scope="col">الإصدار</th>
                  <th className="px-2 py-2 text-start" scope="col">موديل الفهم</th>
                  {UNDERSTANDING_COUNTS.map(([key, label]) => <th key={key} className="px-2 py-2 text-start" scope="col">{label}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y">
                {data.groups.map((row) => (
                  <tr key={JSON.stringify([row.version, row.model])}>
                    <th className="px-2 py-2 text-start font-medium" scope="row"><bdi>{row.version}</bdi></th>
                    <td className="px-2 py-2"><bdi>{row.model ?? "من غير موديل مسجل"}</bdi></td>
                    {UNDERSTANDING_COUNTS.map(([key]) => <td key={key} className="num px-2 py-2">{count(row[key])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/** How classification is doing against the period before: what saved itself, what the person had to fix, what asked. */
export function Quality({ days }: { days: number }) {
  const quality = trpc.admin.getClassificationQuality.useQuery({ days: Math.max(1, days) });
  if (!quality.data) return null;
  const { current, previous } = quality.data;
  const rows: { label: string; hint: string; now: number; before: number; goodWhenUp: boolean; unit: string }[] = [
    { label: "قرار حفظ تلقائي", hint: "التطبيق اختار الحفظ من غير مراجعة", now: current.autoSaveRate, before: previous.autoSaveRate, goodWhenUp: true, unit: "%" },
    { label: "فئة اتغيرت", hint: "النسبة من قرارات الحفظ التلقائي", now: current.silentMistakeRate, before: previous.silentMistakeRate, goodWhenUp: false, unit: "%" },
    { label: "محتاجة مراجعة", hint: "التطبيق اختار يعرض القراءة للمستخدم", now: current.reviewRate, before: previous.reviewRate, goodWhenUp: false, unit: "%" },
    { label: "سألت سؤال", hint: "مين أو فئة إيه", now: current.clarifyRate, before: previous.clarifyRate, goodWhenUp: false, unit: "%" },
    { label: "رجعت للذكاء الاصطناعي", hint: "القاموس والقواعد ماكفوش", now: current.modelShare, before: previous.modelShare, goodWhenUp: false, unit: "%" },
    { label: "الوقت", hint: "متوسط الجملة", now: current.avgTimeMs, before: previous.avgTimeMs, goodWhenUp: false, unit: " مللي" },
  ];
  return (
    <section className="mb-4 rounded-xl border p-4">
      <h2 className="font-bold">كل طرق التصنيف في آخر {days} يوم ({current.total.toLocaleString("ar-EG")} جملة) مقارنة باللي قبلها</h2>
      <dl className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        {rows.map((row) => {
          const delta = row.now - row.before;
          const better = delta === 0 ? null : (delta > 0) === row.goodWhenUp;
          return (
            <div key={row.label} className="rounded-lg bg-muted/40 p-3">
              <dt className="text-xs text-muted-foreground" title={row.hint}>{row.label}</dt>
              <dd className="text-lg font-bold">{row.now}{row.unit}</dd>
              {previous.total > 0 && delta !== 0 && (
                <dd className={`text-xs ${better ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}>{delta > 0 ? "+" : ""}{Math.round(delta * 10) / 10}{row.unit} عن قبلها</dd>
              )}
            </div>
          );
        })}
      </dl>
    </section>
  );
}

type Item = { description?: string; amount?: number; category?: string; subCategory?: string; type?: string; confidence?: number };

/** The question the app asks before AI reads what someone sends: a sentence tried here is read with the staff member's own account. */
function AiConsentQuestion({ companies, onAgreed }: { companies: string[]; onAgreed: () => void }) {
  const agree = trpc.privacy.setAiConsent.useMutation({ onSuccess: onAgreed });
  return (
    <div className="mt-3 space-y-2 rounded-lg bg-muted/40 p-3">
      <p className="font-semibold">قبل ما تجرّب، وافق إن الذكاء الاصطناعي يقرا اللي بتبعته بحسابك</p>
      {aiConsentText(companies).map((part) => (
        <p key={part.title} className="text-sm"><span className="font-semibold">{part.title}</span> {part.body}</p>
      ))}
      <Button disabled={agree.isPending} onClick={() => agree.mutate({ granted: true, textVersion: AI_CONSENT_TEXT_VERSION, companies })}>موافق</Button>
      {agree.error && <p className="text-sm text-red-700">{agree.error.message}</p>}
    </div>
  );
}

/**
 * Types a sentence through the same pipeline the app uses, as the signed-in admin, without saving anything and
 * without leaving a question behind. Its line in the list below is the admin's own.
 */
export function TrySentence() {
  const [text, setText] = useState("");
  const consent = trpc.privacy.aiConsent.useQuery();
  const parse = trpc.ai.parseExpense.useMutation({ onError: () => void consent.refetch() });
  const result = parse.data;
  return (
    <section className="mb-4 rounded-xl border p-4">
      <h2 className="font-bold">جرّب جملة</h2>
      <p className="text-xs text-muted-foreground">بتعدّي على نفس طريق التطبيق بالظبط، بحسابك إنت، ومابتتحفظش في دفترك.</p>
      {consent.data && !consent.data.granted && (
        <AiConsentQuestion companies={consent.data.companies} onAgreed={() => { parse.reset(); void consent.refetch(); }} />
      )}
      <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) parse.mutate({ text: text.trim(), skipClarification: true }); }}>
        <Input className="min-w-64 flex-1" placeholder="اشتريت عيش ب 20 وركبت أوبر ب 85" value={text} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" disabled={!text.trim() || parse.isPending || consent.data?.granted === false}>{parse.isPending ? "بيفهم…" : "افهمها"}</Button>
      </form>
      {parse.error && <p className="mt-2 text-sm text-red-700">{parse.error.message}</p>}
      {result && (
        <div className="mt-3 space-y-2">
          <p className="text-sm">{word(DECISION, result.decision)} · {word(PARSED_BY, result.parsedBy)} · {Math.round(result.overallConfidence ?? 0)}% متأكد · {result.processingTimeMs ?? "—"} مللي</p>
          {(result.items as Item[]).length === 0 ? <p className="text-sm text-muted-foreground">مالقاش أي عملية في الجملة.</p> : (
            <ul className="divide-y rounded-md border text-sm">
              {(result.items as Item[]).map((item, index) => (
                <li key={index} className="flex flex-wrap justify-between gap-2 p-2">
                  <span>{item.description || "—"} · {categoryName(item.category, item.subCategory)}</span>
                  <span className="font-semibold" dir="ltr">{item.type === "income" ? "+" : "−"}{Number(item.amount ?? 0).toLocaleString("en-US")} ج.م</span>
                </li>
              ))}
            </ul>
          )}
          {result.clarificationQuestion && <p className="text-sm text-amber-700 dark:text-amber-400">كان هيسأل: {result.clarificationQuestion}</p>}
        </div>
      )}
    </section>
  );
}

const PARSER_SWITCHES = [
  ["understanding_auto_save", "الحفظ التلقائي للبنود المؤكدة", "لما يكون مقفول، المستخدم بيراجع العملية الأول.", false],
  ["understanding_review_dated", "مراجعة العمليات بتاريخ مختلف", "يعرض العملية للمراجعة لو تاريخها مختلف عن النهارده.", true],
] as const;

const PARSER_THRESHOLDS = [
  ["understanding_review_amount", "مبلغ المراجعة لفئة جديدة", "المبلغ بالجنيه المصري.", 10_000_000],
  ["understanding_auto_max_events", "أقصى عدد بنود للحفظ التلقائي", "الطلبات بعدد أكبر تتعرض للمراجعة.", 80],
  ["understanding_auto_save_alert_percent", "نبّهني لو تعديلات الحفظ التلقائي وصلت", "نسبة مئوية من اللي اتحفظ لوحده في آخر 24 ساعة واتعدّل أو اتمسح. 0 = من غير تنبيه.", 100],
  ["understanding_auto_save_stop_percent", "اقفل الحفظ التلقائي لوحده لو وصلت", "نفس النسبة. 0 = مايتقفلش لوحده.", 100],
] as const;

export function ParserSettings({ open = false }: { open?: boolean } = {}) {
  return (
    <details className="mb-4 rounded-xl border p-4" open={open}>
      <summary className="cursor-pointer font-bold">إعدادات الفهم</summary>
      <SettingsEditor>
        {({ formData, updateField }) => (
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            <div className="space-y-3">
              {PARSER_THRESHOLDS.map(([key, label, hint, max]) => (
                <label key={key} className="block space-y-1 text-sm">
                  <span className="font-semibold">{label}</span>
                  <span className="flex items-center gap-2">
                    <Input dir="ltr" inputMode="numeric" className="w-24" value={formData[key] ?? ""} onChange={(e) => updateField(key, String(Math.min(max, Number(e.target.value.replace(/\D/g, "") || 0))))} />
                  </span>
                  <span className="block text-xs text-muted-foreground">{hint}</span>
                </label>
              ))}
            </div>
            <ul className="divide-y">
              {PARSER_SWITCHES.map(([key, label, hint, defaultOn]) => (
                <li key={key} className="flex items-center justify-between gap-4 py-2">
                  <div><div className="text-sm font-semibold">{label}</div><div className="text-xs text-muted-foreground">{hint}</div></div>
                  <Switch checked={formData[key] === undefined ? defaultOn : formData[key] === "true"} aria-label={label} onCheckedChange={(on) => updateField(key, String(on))} />
                </li>
              ))}
            </ul>
            <PromptSettings formData={formData} updateField={updateField} />
          </div>
        )}
      </SettingsEditor>
    </details>
  );
}

/** What each provider's project takes a minute, beside what recordings sent in the last one. */
function ReadingPace({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const pace = trpc.adminConsole.readingPace.useQuery(undefined, { refetchInterval: 15_000 });
  return (
    <div className="space-y-1 text-sm">
      <label className="block space-y-1">
        <span className="font-semibold">حد التوكنز في الدقيقة لكل مزوّد</span>
        <Input dir="ltr" placeholder="gemini=4000000, openai=2000000" value={value} onChange={(e) => onChange(e.target.value)} />
      </label>
      <p className="text-xs text-muted-foreground">اكتب الرقم من صفحة الحدود عند المزوّد. ساعة الزحمة، التسجيلات بتتوزع على اللي فيه مكان وبتستنى ثواني بدل ما تترفض. فاضي = من غير تنظيم. مفاتيح Gemini الزيادة من نفس المشروع ليها نفس الحد.</p>
      {pace.data && (
        <ul className="text-xs text-muted-foreground">
          {pace.data.map((row) => (
            <li key={`${row.slug}:${row.model}`}>
              <bdi>{row.slug} · {row.model}</bdi>: {row.limit === null ? "من غير حد مكتوب" : `${count(row.lastMinute ?? 0)} من ${count(row.limit)} في آخر دقيقة`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/** The reader's instructions: how long they are, and whether each provider bills them at its cached rate. */
function PromptSettings({ formData, updateField }: { formData: Record<string, string>; updateField: (key: string, value: string) => void }) {
  const status = trpc.adminConsole.promptCache.useQuery();
  const cacheOn = formData.understanding_prompt_cache !== "false";
  const models = status.data ?? [];
  const gemini = models.find((row) => row.breakEvenPerHour);
  return (
    <div className="space-y-3 border-t pt-3 md:col-span-2">
      <label className="block space-y-1 text-sm">
        <span className="font-semibold">طول التعليمات</span>
        <select aria-label="طول التعليمات" className="h-9 rounded-md border bg-background px-2 text-sm"
          value={formData.understanding_prompt_detail === "compact" ? "compact" : "full"}
          onChange={(e) => updateField("understanding_prompt_detail", e.target.value)}>
          <option value="full">كاملة</option>
          <option value="compact">مختصرة</option>
        </select>
        <span className="block text-xs text-muted-foreground">المختصرة من غير شرح الفئات الفرعية وبأمثلة أقل، للمزوّد اللي حدّه في الدقيقة صغير. الاتنين لسه ماتقاسوش على نفس الجمل.</span>
      </label>
      <ReadingPace value={formData.understanding_tokens_per_minute ?? ""} onChange={(value) => updateField("understanding_tokens_per_minute", value)} />
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-sm font-semibold">كاش التعليمات</div>
          <div className="text-xs text-muted-foreground">التعليمات واحدة في كل تسجيل، فكل مزوّد بيحسبها بسعر الكاش بطريقته: Gemini بنعمله كاش بيتخزن ساعة، وClaude وGPT‑5.6 وأحدث بنعلّم التعليمات للكاش (الكتابة بـ1.25 من السعر)، وGPT الأقدم وDeepSeek بيعملوا الكاش لوحدهم من غير تكلفة كتابة.</div>
        </div>
        <Switch checked={cacheOn} aria-label="كاش التعليمات" onCheckedChange={(on) => updateField("understanding_prompt_cache", String(on))} />
      </div>
      {cacheOn && (
        <label className="block space-y-1 text-sm">
          <span className="font-semibold">أقل عدد تسجيلات في الساعة عشان كاش Gemini وClaude وGPT‑5.6 يشتغل</span>
          <Input dir="ltr" inputMode="numeric" className="w-24" value={formData.understanding_prompt_cache_min_per_hour ?? "10"}
            onChange={(e) => updateField("understanding_prompt_cache_min_per_hour", String(Math.min(100_000, Number(e.target.value.replace(/\D/g, "") || 0))))} />
          <span className="block text-xs text-muted-foreground">
            0 = من أول تسجيل. الكاش ده ليه تكلفة تخزين أو كتابة، فبيكسب لما التسجيلات تيجي ورا بعض.{gemini?.breakEvenPerHour ? ` على ${gemini.model} بيوفّر من حوالي ${Math.ceil(gemini.breakEvenPerHour)} تسجيلات في الساعة.` : ""}
          </span>
        </label>
      )}
      <label className="block space-y-1 text-sm">
        <span className="font-semibold">توكنز الكاش بتتحسب على المستخدم بنسبة</span>
        <Input dir="ltr" inputMode="decimal" className="w-24" value={formData.recording_cached_token_weight ?? "0.1"}
          onChange={(e) => updateField("recording_cached_token_weight", e.target.value.replace(/[^\d.]/g, "").slice(0, 5))} />
        <span className="block text-xs text-muted-foreground">من توكنز التسجيل الذكي في الشهر. 0.1 = التوكن اللي اتقرا من الكاش بيتحسب عُشر توكن، قد تكلفته تقريبًا. 1 = بيتحسب كامل.</span>
      </label>
      {status.isLoading ? <p className="text-xs text-muted-foreground">بنحسب…</p> : models.length === 0 ? (
        <p className="text-xs text-muted-foreground">مفيش تسجيلات في آخر 24 ساعة.</p>
      ) : (
        <div className="text-xs text-muted-foreground">
          <div>آخر 24 ساعة، نسبة توكنز الإدخال اللي اتحسبت بسعر الكاش:</div>
          <ul className="mt-1 space-y-0.5">
            {models.map((row) => (
              <li key={row.model}><span dir="ltr">{row.model}</span>: {percent(row.cachedTokens, row.promptTokens)}% · {row.calls.toLocaleString("en-US")} طلب</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
