import { Badge } from "@admin/kit/badge";
import { Input } from "@admin/kit/input";
import { Switch } from "@admin/kit/switch";
import { trpc } from "@admin/lib/trpc";
import { DEFAULT_IOS_SHORTCUTS, ICLOUD_SHORTCUT_LINK, type IosShortcut } from "@contracts/capture";
import { SettingsEditor } from "../../ui/SettingsEditor";

type Props = { formData: Record<string, string>; updateField: (key: string, value: string) => void };

/** A switch that is on unless the admin set it to "false" (the server's own rule for these keys). */
function OnUnlessOff({ formData, updateField, name, label, hint }: Props & { name: string; label: string; hint: string }) {
  const on = formData[name] !== "false";
  return (
    <li className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <div className="text-sm font-semibold">{label}</div>
        <div className="text-xs text-muted-foreground">{hint}</div>
      </div>
      <Switch checked={on} aria-label={label} onCheckedChange={(checked) => updateField(name, String(checked))} />
    </li>
  );
}

function NumberField({ formData, updateField, name, label, hint, fallback, prefix }: Props & { name: string; label: string; hint: string; fallback: string; prefix?: string }) {
  return (
    <div className="space-y-1">
      <label className="text-sm font-semibold" htmlFor={name}>{label}</label>
      <div className="flex items-center gap-2">
        {prefix && <span className="text-sm">{prefix}</span>}
        <Input id={name} dir="ltr" inputMode="decimal" className="w-32" value={formData[name] ?? fallback} onChange={(e) => updateField(name, e.target.value.replace(/[^\d.]/g, ""))} />
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function shortcutsOf(raw: string | undefined): IosShortcut[] {
  try {
    const value = raw?.trim() ? JSON.parse(raw) : null;
    return Array.isArray(value) && value.length ? value : DEFAULT_IOS_SHORTCUTS;
  } catch {
    return DEFAULT_IOS_SHORTCUTS;
  }
}

/**
 * The ready-made iPhone shortcuts (decision 0061): one per word a bank writes. The owner builds each shortcut once on
 * an iPhone with iOS 27 and the store build, shares it as an iCloud link and pastes the link here. A word with no link
 * shows the manual setup in the app.
 */
function IosShortcuts({ formData, updateField }: Props) {
  const list = shortcutsOf(formData.capture_ios_shortcuts);
  const save = (next: IosShortcut[]) => updateField("capture_ios_shortcuts", JSON.stringify(next));
  const change = (index: number, patch: Partial<IosShortcut>) => save(list.map((item, at) => (at === index ? { ...item, ...patch } : item)));
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h3 className="font-semibold">اختصارات الآيفون الجاهزة</h3>
      <p className="text-xs text-muted-foreground">
        لكل كلمة اختصار: اعمله مرة واحدة على آيفون عليه iOS 27 والنسخة الرسمية، وشاركه برابط iCloud والزقه هنا. لما تعدّل
        الاختصار وتشاركه تاني، زوّد رقم النسخة عشان الموبايلات تعرف إن فيه أحدث. الكلمة اللي من غير رابط بتظهر في التطبيق
        بالطريقة اليدوية.
      </p>
      <ul className="divide-y">
        {list.map((item, index) => {
          const badLink = !!item.url && !ICLOUD_SHORTCUT_LINK.test(item.url);
          return (
            <li key={index} className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[6rem_1fr_5rem_auto] sm:items-center">
              <Input aria-label="الكلمة" value={item.word} onChange={(e) => change(index, { word: e.target.value })} />
              <div className="space-y-1">
                <Input aria-label={`رابط اختصار ${item.word}`} dir="ltr" placeholder="https://www.icloud.com/shortcuts/…" value={item.url ?? ""}
                  onChange={(e) => change(index, { url: e.target.value.trim() || null })} />
                {badLink && <p className="text-xs text-destructive">ده مش رابط iCloud لاختصار، والتطبيق هيتجاهله.</p>}
              </div>
              <Input aria-label={`نسخة اختصار ${item.word}`} dir="ltr" inputMode="numeric" value={String(item.version)}
                onChange={(e) => change(index, { version: Math.max(1, Number.parseInt(e.target.value.replace(/\D/g, ""), 10) || 1) })} />
              <label className="flex items-center gap-2 text-xs">
                <Switch checked={item.common} aria-label={`${item.word} الأكثر استخدامًا`} onCheckedChange={(common) => change(index, { common })} />
                الأكثر استخدامًا
              </label>
              <Input className="sm:col-span-4" aria-label={`بنوك ${item.word}`} dir="ltr" placeholder="cib, nbe (البنوك اللي بتكتب الكلمة دي)" value={item.sources.join(", ")}
                onChange={(e) => change(index, { sources: e.target.value.split(",").map((slug) => slug.trim()).filter(Boolean) })} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function PausedSourcesPicker({ formData, updateField }: Props) {
  const catalog = trpc.captureAdmin.catalog.useQuery();
  const sources = (catalog.data?.sources ?? []).filter((s) => s.kind !== "sms_app");
  const bySlug = new Map(sources.map((s) => [s.slug.toLowerCase(), s]));
  const current = [
    ...new Set(
      (formData.capture_paused_sources ?? "")
        .split(/[,،\s]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const setList = (next: string[]) => updateField("capture_paused_sources", next.join(","));
  const available = sources.filter((s) => !current.includes(s.slug.toLowerCase()));
  return (
    <div className="space-y-2">
      <div className="text-sm font-semibold">بنوك موقفة عن التسجيل لوحدها</div>
      <div className="flex flex-wrap items-center gap-2">
        {current.length === 0 ? (
          <span className="text-xs text-muted-foreground">مفيش بنوك موقفة دلوقتي.</span>
        ) : (
          current.map((slug) => {
            const found = bySlug.get(slug);
            return (
              <Badge key={slug} variant={found ? "secondary" : "destructive"} className="gap-1.5 py-1">
                <span>{found ? `${found.nameAr} (${slug})` : slug}</span>
                <button
                  type="button"
                  aria-label={`شيل ${slug}`}
                  className="text-xs opacity-70 hover:opacity-100"
                  onClick={() => setList(current.filter((item) => item !== slug))}
                >
                  ×
                </button>
              </Badge>
            );
          })
        )}
      </div>
      {available.length > 0 && (
        <div className="flex items-center gap-2">
          <select
            aria-label="وقّف بنك عن التسجيل لوحده"
            className="h-9 rounded-md border bg-background px-2 text-sm"
            defaultValue=""
            onChange={(e) => {
              const slug = e.target.value;
              if (slug) setList([...current, slug]);
              e.target.value = "";
            }}
          >
            <option value="" disabled>اختار بنك توقفه عن التسجيل لوحده…</option>
            {available.map((s) => (
              <option key={s.slug} value={s.slug}>{s.nameAr} ({s.slug})</option>
            ))}
          </select>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        رسايلها بتتقري وبتستنى المستخدم يأكدها. تقدر كمان توقف أو ترجّع أي بنك مباشرة من تبويب «البنوك والمحافظ» أو «الأرقام».
      </p>
    </div>
  );
}

/** Capture's switches and limits, in one place, saved with the save bar like every other setting. */
export function CaptureSettings() {
  return (
    <SettingsEditor>
      {(props) => (
        <div className="space-y-4">
          <section className="rounded-xl border p-4">
            <h3 className="font-semibold">التشغيل</h3>
            <ul className="divide-y">
              <OnUnlessOff {...props} name="capture_enabled" label="تسجيل رسايل البنك" hint="لو قفلته، مفيش رسالة بتتسجل، وكل موبايل بيحتفظ برسايله لحد 30 يوم. لما تفتحه، الأندرويد بيبعتها لوحده في خلال نص ساعة، والآيفون لما صاحبه يفتح التطبيق." />
              <OnUnlessOff {...props} name="sms_ai_enabled" label="قراءة الذكاء الاصطناعي" hint="هو اللي بيقرا كل رسالة. لو قفلته، الرسايل بتستنى ومابتتسجلش." />
              <OnUnlessOff {...props} name="capture_questions_enabled" label="أسئلة «صرفتها في إيه»" hint="تسمح للمستخدم يفتح الأسئلة بعد الحفظ من إعداداته. كل مستخدم بيقرر لنفسه." />
            </ul>
            <div className="mt-2 flex items-center justify-between gap-4 border-t pt-3">
              <div>
                <div className="text-sm font-semibold">حفظ عينات الرسايل</div>
                <div className="text-xs text-muted-foreground">بنحتفظ برسايل متخبّي منها الأرقام، من اللي وافقوا بس، عشان نحسّن القراية. مقفولة لحد ما المحامي يوافق على مدة الحفظ.</div>
              </div>
              <Switch checked={props.formData.capture_samples_enabled === "true"} aria-label="حفظ عينات الرسايل" onCheckedChange={(on) => props.updateField("capture_samples_enabled", String(on))} />
            </div>
          </section>

          <section className="grid gap-4 rounded-xl border p-4 md:grid-cols-2">
            <h3 className="font-semibold md:col-span-2">الحدود</h3>
            <NumberField {...props} name="capture_monthly_limit_free" fallback="50" label="عمليات في الشهر (المجانية)" hint="بعدها العمليات بتتعلق وتتسجل لو اشترك. 0 = من غير حد." />
            <NumberField {...props} name="capture_monthly_limit_pro" fallback="0" label="عمليات في الشهر (Pro)" hint="0 = من غير حد." />
            <NumberField {...props} name="capture_monthly_limit_ultra" fallback="0" label="عمليات في الشهر (Ultra)" hint="0 = من غير حد." />
            <NumberField {...props} name="capture_ai_tokens_free" fallback="2000000" label="رصيد توكنز قراية الرسايل (المجانية)" hint="سقف التوكنز الشهري لقراية رسايل البنوك في الباقة المجانية." />
            <NumberField {...props} name="capture_daily_signal_limit" fallback="1000" label="رسايل في اليوم لكل مستخدم" hint="حماية من موبايل بيبعت رسايل كتير غلط. بعدها الموبايل بيستنى لنص الليل." />
            <NumberField {...props} name="capture_daily_question_notices" fallback="2" label="إشعارات الأسئلة في اليوم" hint="الباقي بيستنى جوه التطبيق." />
            <NumberField {...props} name="capture_ai_daily_cost_cap_usd" fallback="50" prefix="$" label="سقف تكلفة القراية في اليوم" hint={`لكل المستخدمين مع بعض، والباقة المجانية لحد ${props.formData.ai_daily_free_share_percent || "80"}% منه (من صفحة التشغيل). بعده الرسايل بتستنى لبكره، ومابتضيعش. لازم أكبر من صفر.`} />
            <NumberField {...props} name="capture_ai_daily_reads_free" fallback="40" label="رسايل بتتقري في اليوم للشخص (المجانية)" hint="الباقي بيستنى لبكره، عشان موبايل واحد ماياخدش من نصيب غيره. الرسايل القديمة المستوردة ليها نفس العدد لوحدها. 0 = من غير حد." />
            <NumberField {...props} name="capture_ai_daily_reads_paid" fallback="200" label="رسايل بتتقري في اليوم للشخص (المدفوعة)" hint="زي اللي فوق، لـ Pro وUltra. 0 = من غير حد." />
            <NumberField {...props} name="capture_ai_tokens_free_new_account" fallback="0" label="رصيد توكنز الحساب المجاني الجديد" hint="رصيد أقل لقراية الرسايل في أول أيام الحساب. 0 = رصيد الباقة كله." />
            <NumberField {...props} name="capture_ai_concurrency" fallback="64" label="قرايات في نفس الوقت" hint="أقصى عدد نداءات للموديل شغالة مع بعض." />
          </section>

          <IosShortcuts {...props} />

          <section className="space-y-3 rounded-xl border p-4">
            <h3 className="font-semibold">لمين</h3>
            <div className="space-y-1">
              <label className="text-sm font-semibold" htmlFor="capture_platforms">الأنظمة المسموح لها</label>
              <Input id="capture_platforms" dir="ltr" placeholder="android,ios" value={props.formData.capture_platforms ?? "android,ios"} onChange={(e) => props.updateField("capture_platforms", e.target.value)} />
              <p className="text-xs text-muted-foreground">اكتب android,ios للاثنين أو android بس.</p>
            </div>
            <div className="space-y-1">
              <label className="text-sm font-semibold" htmlFor="capture_beta_users">مستخدمين التجربة بس</label>
              <Input id="capture_beta_users" dir="ltr" placeholder="local:12, oauth:7" value={props.formData.capture_beta_users ?? ""} onChange={(e) => props.updateField("capture_beta_users", e.target.value)} />
              <p className="text-xs text-muted-foreground">فاضي = لكل الناس.</p>
            </div>
            <PausedSourcesPicker {...props} />
          </section>
        </div>
      )}
    </SettingsEditor>
  );
}
