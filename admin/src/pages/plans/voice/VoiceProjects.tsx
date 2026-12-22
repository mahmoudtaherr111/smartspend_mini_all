import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@admin/kit/badge";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { Switch } from "@admin/kit/switch";
import { trpc, type RouterOutputs } from "@admin/lib/trpc";
import { Confirm } from "../../../ui/Confirm";
import { LoadError, Loading } from "../../../ui/states";
import { count } from "../../../ui/words";
import { Field, NumberInput, Panel, Select, Stat } from "./fields";

type Project = RouterOutputs["voice"]["adminProjects"]["projects"][number];
type Status = Project["status"];
type Lines = RouterOutputs["voice"]["adminProjects"]["lines"]["day"];
type Audience = "all" | "paid_plans" | "free_plan";

interface Form {
  id?: number;
  label: string;
  apiKey: string;
  tier: "free" | "paid";
  maxCalls: string;
  inputTpm: string;
  priority: string;
  isActive: boolean;
  audience: Audience;
  note: string;
}

const EMPTY: Form = { label: "", apiKey: "", tier: "free", maxCalls: "5", inputTpm: "65000", priority: "10", isActive: true, audience: "all", note: "" };

const AUDIENCES: [Audience, string][] = [["all", "كل الباقات"], ["paid_plans", "Pro وUltra بس"], ["free_plan", "المجاني بس"]];

/** Why a call was refused, in the owner's words; the reasons are `voice.startCall`'s. */
const REFUSALS: Record<string, string> = {
  pool_full: "الخطوط مشغولة",
  provider_quota: "حصة جوجل خلصت",
  unavailable: "مفيش مشروع شغال",
  user_busy: "عنده مكالمة تانية",
  trial_consent: "لسه ما وافقش على التجريبي",
  month_used: "دقايق الشهر خلصت",
  daily_calls: "مكالمات اليوم خلصت",
  daily_cost_cap: "حد التكلفة اليومي",
  monthly_cost_cap: "حد التكلفة الشهري",
  monthly_tokens: "حد التوكنز الشهري",
  rate_limited: "محاولات كتير ورا بعض",
  disabled: "الباقة مفيهاش مكالمات",
  kill_switch: "المكالمات موقوفة",
};

const formFrom = (p: Project): Form => ({
  id: p.id,
  label: p.label,
  apiKey: "",
  tier: p.tier === "paid" ? "paid" : "free",
  maxCalls: String(p.maxCalls),
  inputTpm: String(p.inputTpm),
  priority: String(p.priority),
  isActive: p.isActive,
  audience: p.audience === "paid_plans" || p.audience === "free_plan" ? p.audience : "all",
  note: p.note ?? "",
});

const TEST_WORDS: Record<string, string> = {
  provider_quota: "المشروع مليان أو الحصة خلصت دلوقتي",
  provider_error: "جوجل رفضت الإعداد",
  timeout: "جوجل ما ردتش في 10 ثواني",
  transport_error: "مش قادرين نوصل لجوجل",
  http_400: "المفتاح أو الموديل مش مقبول",
  provider_key: "جوجل رفضت المفتاح: غلط أو متوقف",
};

/** What happened on the lines in the last 24 hours, with the last hour beside it; busy refusals say more seats are needed. */
function LinesToday({ day, hour }: { day: Lines; hour: Lines }) {
  const asked = day.started + day.refusedBusy;
  const share = asked ? (day.refusedBusy / asked) * 100 : 0;
  return (
    <Panel title="الخطوط في آخر 24 ساعة" note="«اترفضت للزحمة» يعني الناس طلبت ومفيش مكان. لو عدّت 5% زوّد مشروع. بيوصلك تنبيه لوحده لو ده حصل في ربع ساعة.">
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="مكالمات بدأت" value={count(day.started)} hint={`آخر ساعة: ${count(hour.started)}`} />
        <Stat label="اترفضت للزحمة" value={<span className={share > 5 ? "text-red-600" : undefined}>{count(day.refusedBusy)}{asked > 0 && ` (${share.toFixed(1)}%)`}</span>} hint={`آخر ساعة: ${count(hour.refusedBusy)}`} />
        <Stat label="أعلى عدد مكالمات مع بعض" value={count(day.peakCalls)} />
        <Stat label="كمّلت على مشروع تاني" value={count(day.moved)} hint={`رفض من جوجل: ${count(day.quota)}`} />
      </dl>
      {day.refusals.length > 0 && (
        <p className="mt-3 text-xs text-muted-foreground">
          أسباب الرفض: {day.refusals.map((r) => `${REFUSALS[r.reason] ?? r.reason} ${count(r.count)}`).join(" · ")}
        </p>
      )}
    </Panel>
  );
}

/** One project's live state: calls now against its cap, new input tokens this minute against 80% of its limit. */
function Live({ status, maxCalls, inputTpm }: { status: Status; maxCalls: number; inputTpm: number }) {
  if (!status) return <span className="text-xs text-muted-foreground">مش شغال</span>;
  const share = inputTpm > 0 ? Math.min(1, status.inputLastMinute / (inputTpm * 0.8)) : 0;
  return (
    <div className="space-y-1 text-xs">
      <div>
        مكالمات دلوقتي: <span className="num font-semibold">{count(status.inUse)}</span> من <span className="num">{count(maxCalls)}</span>
      </div>
      <div className="flex items-center gap-2">
        <div className="h-2 w-28 overflow-hidden rounded bg-muted" aria-hidden>
          <div className={`h-full ${share > 0.9 ? "bg-red-500" : share > 0.6 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${Math.round(share * 100)}%` }} />
        </div>
        <span>
          توكنز آخر دقيقة <span className="num">{count(status.inputLastMinute)}</span>
        </span>
      </div>
      {status.pausedForMs > 0 && (
        <Badge variant="destructive">واقف {Math.ceil(status.pausedForMs / 1000)} ث بعد رفض من جوجل</Badge>
      )}
    </div>
  );
}

/**
 * The Google projects live calls run on (decision 0086): each project takes up to its cap of calls at once and stops
 * taking new ones at 80% of its input tokens a minute; a call stays on its project. Keys are stored sealed and never
 * shown again.
 */
export function VoiceProjects() {
  const utils = trpc.useUtils();
  const list = trpc.voice.adminProjects.useQuery(undefined, { refetchInterval: 5_000 });
  const [form, setForm] = useState<Form | null>(null);
  const [removing, setRemoving] = useState<Project | null>(null);
  const save = trpc.voice.adminSaveProject.useMutation({
    onSuccess: () => {
      toast.success("اتحفظ. السيرفرات التانية بتاخده خلال 10 ثواني.");
      setForm(null);
      void utils.voice.adminProjects.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });
  const remove = trpc.voice.adminDeleteProject.useMutation({
    onSuccess: () => {
      toast.success("المشروع اتشال.");
      setRemoving(null);
      void utils.voice.adminProjects.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });
  const test = trpc.voice.adminTestProject.useMutation({
    onSuccess: (result) => {
      if (result.ok) toast.success(`المفتاح شغال (${count(result.ms)} مللي ثانية)`);
      else toast.error(`المفتاح ما فتحش جلسة: ${TEST_WORDS[result.reason ?? ""] ?? result.reason}`);
      void utils.voice.adminProjects.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });

  if (list.isLoading) return <Loading />;
  if (list.isError || !list.data) return <LoadError message="مش قادرين نجيب المشاريع." onRetry={() => list.refetch()} />;
  const { projects, fallback, globalCap, model, lines } = list.data;
  const active = projects.filter((p) => p.isActive);
  const seats = active.reduce((n, p) => n + p.maxCalls, 0);
  const inUse = active.reduce((n, p) => n + (p.status?.inUse ?? 0), 0);

  const submit = () => {
    if (!form) return;
    save.mutate({
      ...(form.id ? { id: form.id } : {}),
      label: form.label,
      ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
      tier: form.tier,
      maxCalls: Number(form.maxCalls || 0),
      inputTpm: Number(form.inputTpm || 0),
      priority: Number(form.priority || 0),
      audience: form.audience,
      isActive: form.isActive,
      note: form.note.trim() || null,
    });
  };

  return (
    <div className="space-y-4">
      <LinesToday day={lines.day} hour={lines.hour} />
      <Panel
        title="مشاريع جوجل للمكالمات"
        note={
          <>
            كل مشروع في Google AI Studio بيشيل 7 مكالمات مفتوحة بالكتير، والتامنة بتترفض، فبنقف عند 5. كمان كل مشروع ليه حد توكنز جديدة في الدقيقة
            (التعليمات وكلام المستخدم ونتايج الأدوات، مش اللي الموديل بيعيد قرايته). لو المشروع عدّى الحد، جوجل بتقفل المكالمات الشغالة عليه، فالسيرفر
            بيبطّل يدّيله مكالمات جديدة عند 80%. المكالمة الجديدة بتروح للمشروع اللي فيه أماكن فاضية أكتر، وبتفضل عليه لحد ما تخلص.
          </>
        }
        actions={<Button size="sm" onClick={() => setForm({ ...EMPTY })}>أضف مشروع</Button>}
      >
        <div className="mb-3 grid gap-3 text-sm md:grid-cols-3">
          <div className="rounded-lg bg-muted/40 p-3">
            <div className="text-xs text-muted-foreground">مكالمات ممكنة في نفس الوقت</div>
            <div className="num text-lg font-bold">{active.length ? count(globalCap > 0 && active.length > 1 ? Math.min(seats, globalCap) : seats) : "—"}</div>
            {globalCap > 0 && active.length > 1 && seats > globalCap && (
              <div className="text-xs text-amber-700">الحد العام في «السعة» ({count(globalCap)}) أقل من مجموع المشاريع.</div>
            )}
          </div>
          <div className="rounded-lg bg-muted/40 p-3">
            <div className="text-xs text-muted-foreground">شغالة دلوقتي</div>
            <div className="num text-lg font-bold">{count(active.length ? inUse : fallback?.inUse ?? 0)}</div>
          </div>
          <div className="rounded-lg bg-muted/40 p-3">
            <div className="text-xs text-muted-foreground">الموديل</div>
            <div className="font-semibold" dir="ltr">{model}</div>
          </div>
        </div>

        {projects.length === 0 && (
          <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            مفيش مشاريع. المكالمات شغالة على مفتاح «إعداد الذكاء» كمشروع واحد، بالسعة اللي في «الإعدادات والحدود».
            {fallback && <> دلوقتي: {count(fallback.inUse)} مكالمة، و{count(fallback.inputLastMinute)} توكن في آخر دقيقة.</>}
          </p>
        )}

        <div className="divide-y">
          {projects.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-40 space-y-1">
                <div className="flex items-center gap-2 font-semibold">
                  {p.label}
                  <Badge variant={p.tier === "paid" ? "default" : "secondary"}>{p.tier === "paid" ? "مدفوع" : "مجاني"}</Badge>
                  {!p.isActive && <Badge variant="outline">متوقف</Badge>}
                  {p.audience !== "all" && <Badge variant="outline">{AUDIENCES.find(([id]) => id === p.audience)?.[1]}</Badge>}
                  {p.keyRefusedAt && <Badge variant="destructive">جوجل رفضت المفتاح: غيّره أو جرّبه</Badge>}
                  {!p.keyReadable && <Badge variant="destructive">المفتاح مش بيتفتح: دخّله تاني</Badge>}
                </div>
                <div className="text-xs text-muted-foreground">
                  {count(p.maxCalls)} مكالمة · {count(p.inputTpm)} توكن/دقيقة · أولوية {count(p.priority)}
                  {p.note ? ` · ${p.note}` : ""}
                </div>
                <div className="text-xs text-muted-foreground">
                  آخر 24 ساعة: {count(p.day.started)} مكالمة بدأت · {count(p.day.quota)} رفض حصة
                </div>
                {p.suggestion && p.suggestion.calls !== p.maxCalls && (
                  <div className="text-xs text-amber-700 dark:text-amber-400">
                    المقترح من أرقام آخر 7 أيام: {count(p.suggestion.calls)} مكالمة (أتقل مكالمة أخدت {count(p.suggestion.perCall)} توكن في دقيقة).{" "}
                    <button type="button" className="font-semibold underline" onClick={() => setForm({ ...formFrom(p), maxCalls: String(p.suggestion!.calls) })}>راجع وطبّق</button>
                  </div>
                )}
              </div>
              <Live status={p.isActive ? p.status : null} maxCalls={p.maxCalls} inputTpm={p.inputTpm} />
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={test.isPending} onClick={() => test.mutate({ id: p.id })}>جرّب</Button>
                <Button size="sm" variant="outline" onClick={() => setForm(formFrom(p))}>عدّل</Button>
                <Button size="sm" variant="outline" onClick={() => setRemoving(p)}>شيل</Button>
              </div>
            </div>
          ))}
        </div>
      </Panel>

      {form && (
        <Panel title={form.id ? `تعديل ${form.label}` : "مشروع جديد"} note="المفتاح بيتخزن متشفر ومش بيتعرض تاني. في التعديل، سيبه فاضي عشان المفتاح القديم يفضل زي ما هو.">
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="الاسم" hint="اسم يفرّق المشروع، مثلاً «مشروع 3». ما تكتبش فيه المفتاح.">
              <Input aria-label="اسم المشروع" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
            </Field>
            <Field label="مفتاح Gemini API" hint="من Google AI Studio ← API keys، لمشروع ما يكونش عليه أي شغل تاني.">
              <Input aria-label="المفتاح" type="password" dir="ltr" autoComplete="off" value={form.apiKey} placeholder={form.id ? "سيبه فاضي عشان القديم يفضل" : ""} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} />
            </Field>
            <Field label="النوع" hint="المجاني: شروط جوجل بتسمح لها تستخدم اللي بيتبعت. المدفوع: مفيش ده.">
              <Select label="النوع" value={form.tier} onChange={(v) => setForm({ ...form, tier: v === "paid" ? "paid" : "free" })} options={[["free", "مجاني"], ["paid", "مدفوع"]]} />
            </Field>
            <Field label="أقصى مكالمات في نفس الوقت" hint="جوجل بترفض الجلسة التامنة، و5 بتسيب مكانين للأمان. 0 = المشروع ما ياخدش مكالمات جديدة.">
              <NumberInput label="أقصى مكالمات" value={form.maxCalls} onChange={(v) => setForm({ ...form, maxCalls: v })} unit="مكالمة" />
            </Field>
            <Field label="توكنز الدخول في الدقيقة" hint="من AI Studio ← Rate limits للموديل Live. المكالمات الجديدة بتقف عند 80% منه. 0 = من غير حد.">
              <NumberInput label="توكنز الدقيقة" value={form.inputTpm} onChange={(v) => setForm({ ...form, inputTpm: v })} unit="توكن/دقيقة" className="w-36" />
            </Field>
            <Field label="مين يستخدمه" hint="مثلاً مشروع مدفوع لـ Pro وUltra بس، والمجاني على المشاريع المجانية.">
              <Select label="مين يستخدمه" value={form.audience} onChange={(v) => setForm({ ...form, audience: v as Audience })} options={AUDIENCES} />
            </Field>
            <Field label="الأولوية" hint="الأقل الأول لما مشروعين يبقى فيهم نفس الأماكن الفاضية.">
              <NumberInput label="الأولوية" value={form.priority} onChange={(v) => setForm({ ...form, priority: v })} />
            </Field>
            <Field label="ملاحظة">
              <Input aria-label="ملاحظة" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            </Field>
            <Field label="شغال">
              <Switch checked={form.isActive} aria-label="المشروع شغال" onCheckedChange={(on) => setForm({ ...form, isActive: on })} />
            </Field>
          </div>
          <div className="mt-4 flex gap-2">
            <Button onClick={submit} disabled={save.isPending || !form.label.trim() || (!form.id && form.apiKey.trim().length < 20)}>احفظ</Button>
            <Button variant="outline" disabled={test.isPending || (!form.id && form.apiKey.trim().length < 20)} onClick={() => test.mutate(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : { id: form.id })}>جرّب المفتاح</Button>
            <Button variant="ghost" onClick={() => setForm(null)}>إلغاء</Button>
          </div>
        </Panel>
      )}

      <Confirm
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`شيل ${removing?.label ?? ""}؟`}
        confirmLabel="شيل"
        danger
        busy={remove.isPending}
        onConfirm={() => removing && remove.mutate({ id: removing.id })}
      >
        المفتاح بيتمسح من السيرفر. لو عليه مكالمات شغالة، وقّفه الأول من «عدّل»: المكالمات بتكمّل، والجديدة بتروح للمشاريع التانية.
      </Confirm>
    </div>
  );
}
