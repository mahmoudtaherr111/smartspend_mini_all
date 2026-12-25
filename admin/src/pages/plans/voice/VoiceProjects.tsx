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
import { faultFromReason, VOICE_FAULTS } from "@contracts/voice-faults";
import { Field, NumberInput, Panel, Select, Stat } from "./fields";

type Project = RouterOutputs["voice"]["adminProjects"]["projects"][number];
type Status = Project["status"];
type Lines = RouterOutputs["voice"]["adminProjects"]["lines"]["day"];
type Health = RouterOutputs["voice"]["adminProjects"]["health"];
type Faults = RouterOutputs["voice"]["adminProjects"]["faults"];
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
  month_used: "دقايق الشهر خلصت",
  daily_calls: "مكالمات اليوم خلصت",
  daily_cost_cap: "حد التكلفة اليومي",
  monthly_cost_cap: "حد التكلفة الشهري",
  monthly_tokens: "حد التوكنز الشهري",
  rate_limited: "محاولات كتير ورا بعض",
  disabled: "الباقة مفيهاش مكالمات",
  kill_switch: "المكالمات موقوفة",
};

/** A project with something wrong now goes to the top of the list. */
const needsLook = (p: Project) => p.isActive && (Boolean(p.keyRefusedAt) || !p.keyReadable || (p.status?.pausedForMs ?? 0) > 0 || (p.status?.troubledForMs ?? 0) > 0);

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

/** Why a tested key opened no call; a full project answers the quota refusal too. */
const testWords = (reason: string | undefined) =>
  reason === "provider_quota" ? "المشروع مليان أو الحصة خلصت دلوقتي" : `${VOICE_FAULTS[faultFromReason(reason ?? "")].title} (${reason})`;

const HEALTH: Record<Health["state"], { title: string; tone: string }> = {
  ok: { title: "كله شغال", tone: "bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200" },
  faulty: { title: "المكالمات شغالة، بس فيه مفتاح عليه مشكلة", tone: "bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200" },
  tight: { title: "ضغط عالي: الخطوط قربت تتملي", tone: "bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200" },
  full: { title: "الخطوط مليانة: اللي بيتصل دلوقتي بيترفض", tone: "bg-red-50 text-red-900 dark:bg-red-950/30 dark:text-red-200" },
  down: { title: "المكالمات واقفة: مفيش مشروع بياخد مكالمات", tone: "bg-red-50 text-red-900 dark:bg-red-950/30 dark:text-red-200" },
};

/** The lines now, in one box: whether calls get in, how full they are, and what holds seats back. */
function HealthNow({ health, model }: { health: Health; model: string }) {
  const { title, tone } = HEALTH[health.state];
  const share = health.seats ? Math.min(1, health.inUse / health.seats) : 0;
  const held = [
    health.paused && `${count(health.paused)} واقف مؤقتًا بعد رفض من جوجل`,
    health.tokenFull && `${count(health.tokenFull)} توكنز الدقيقة عليه خلصت`,
    health.troubled && `${count(health.troubled)} فيه عطل وبيتساب للآخر`,
    health.broken && `${count(health.broken)} مفتاحه مش شغال`,
    health.staffOnly && `${count(health.staffOnly)} لفريق العمل بس`,
  ].filter(Boolean);
  return (
    <div className={`mb-3 space-y-2 rounded-lg p-3 text-sm ${tone}`} role="status">
      <div className="font-bold">{title}</div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span>شغالة دلوقتي <b className="num">{count(health.inUse)}</b> من <b className="num">{count(health.seats)}</b></span>
        <span>فاضي <b className="num">{count(health.free)}</b></span>
        <span>مفاتيح شغالة <b className="num">{count(health.open)}</b></span>
        <span>الموديل <b dir="ltr">{model}</b></span>
      </div>
      <div className="h-2 overflow-hidden rounded bg-background/70" aria-hidden>
        <div className={`h-full ${share >= 1 ? "bg-red-500" : share >= 0.8 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${Math.round(share * 100)}%` }} />
      </div>
      {held.length > 0 && <div>{held.join(" · ")}</div>}
    </div>
  );
}

const slotTime = (value: string | Date) => new Date(value).toLocaleString("ar-EG-u-nu-latn", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: "Africa/Cairo" });

/** What failed in the last day: which key, what kind, how many times, and what to do about it. */
function FaultLog({ faults }: { faults: Faults }) {
  return (
    <Panel title="الأعطال في آخر 24 ساعة" note="كل عطل باسم المفتاح ونوعه. أول مرة بيحصل بيوصلك تنبيه في الجرس اللي فوق، ولو فضل يتكرر بيوصلك مرة كل ساعة.">
      {faults.length === 0 ? (
        <p className="text-sm text-muted-foreground">مفيش أعطال.</p>
      ) : (
        <ul className="max-h-96 divide-y overflow-y-auto text-sm">
          {faults.map((fault) => {
            const words = VOICE_FAULTS[fault.code];
            return (
              <li key={`${String(fault.slot)}:${fault.project}:${fault.code}`} className="space-y-0.5 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span><b>{fault.label}</b>: {words.title}{fault.count > 1 && <> (<span className="num">{count(fault.count)}</span> مرات)</>}</span>
                  <span className="text-xs text-muted-foreground">{slotTime(fault.slot)}</span>
                </div>
                <div className="text-xs text-muted-foreground">{words.meaning} {words.action}</div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

/** What happened on the lines in the last 24 hours, with the last hour beside it; busy refusals say more seats are needed. */
function LinesToday({ day, hour }: { day: Lines; hour: Lines }) {
  const asked = day.started + day.refusedBusy;
  const share = asked ? (day.refusedBusy / asked) * 100 : 0;
  return (
    <Panel title="الخطوط في آخر 24 ساعة" note="«اترفضت للزحمة» يعني الناس طلبت ومفيش مكان. لو عدّت 5% زوّد مشروع. بيوصلك تنبيه لوحده لو ده حصل في نص ساعة.">
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="مكالمات بدأت" value={count(day.started)} hint={`آخر ساعة: ${count(hour.started)}`} />
        <Stat label="اترفضت للزحمة" value={<span className={share > 5 ? "text-red-600" : undefined}>{count(day.refusedBusy)}{asked > 0 && ` (${share.toFixed(1)}%)`}</span>} hint={`آخر ساعة: ${count(hour.refusedBusy)}`} />
        <Stat label="أعلى عدد مكالمات مع بعض" value={count(day.peakCalls)} />
        <Stat label="كمّلت على مشروع تاني" value={count(day.moved)} hint={`أعطال من جوجل: ${count(day.faults)}`} />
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
      {status.troubledForMs > 0 && <Badge variant="destructive">فيه عطل: بيتساب للآخر {Math.ceil(status.troubledForMs / 1000)} ث</Badge>}
    </div>
  );
}

/**
 * The Google projects live calls run on (decisions 0086 and 0089): adding one adds its calls to the total. Each project takes up to its cap of calls at once and stops
 * taking new ones at 80% of its input tokens a minute; a call stays on its project. Keys are stored sealed and never
 * shown again.
 */
export function VoiceProjects() {
  const utils = trpc.useUtils();
  const list = trpc.voice.adminProjects.useQuery(undefined, { refetchInterval: 5_000 });
  const [form, setForm] = useState<Form | null>(null);
  const [removing, setRemoving] = useState<Project | null>(null);
  const save = trpc.voice.adminSaveProject.useMutation({
    onSuccess: (saved, sent) => {
      toast.success("اتحفظ. السيرفرات التانية بتاخده خلال 10 ثواني.");
      setForm(null);
      void utils.voice.adminProjects.invalidate();
      // A new key is tried right away, so a wrong one is known now and not from a user's call.
      if (sent.apiKey) test.mutate({ id: saved.id });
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
      else toast.error(`المفتاح ما فتحش مكالمة: ${testWords(result.reason)}`);
      void utils.voice.adminProjects.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });

  if (list.isLoading) return <Loading />;
  if (list.isError || !list.data) return <LoadError message="مش قادرين نجيب المشاريع." onRetry={() => list.refetch()} />;
  const { projects, fallback, health, faults, model, lines } = list.data;
  const names = new Set(projects.map((p) => p.label));
  let next = projects.length + 1;
  while (names.has(`مشروع ${next}`)) next += 1;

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
            بيبطّل يدّيله مكالمات جديدة عند 80%. المكالمة الجديدة بتروح للمشروع اللي عليه أقل ضغط، وبتفضل عليه لحد ما تخلص. كل مشروع بتضيفه بيزوّد
            العدد الكلي على طول.
          </>
        }
        actions={<Button size="sm" onClick={() => setForm({ ...EMPTY, label: `مشروع ${next}` })}>أضف مشروع</Button>}
      >
        <HealthNow health={health} model={model} />

        {projects.length === 0 && (
          <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            مفيش مشاريع. المكالمات شغالة على مفتاح «إعداد الذكاء» كمشروع واحد، بالسعة اللي في «الإعدادات والحدود».
            {fallback && <> دلوقتي: {count(fallback.inUse)} مكالمة، و{count(fallback.inputLastMinute)} توكن في آخر دقيقة.</>}
          </p>
        )}

        <div className="divide-y">
          {[...projects].sort((a, b) => Number(needsLook(b)) - Number(needsLook(a))).map((p) => (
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
                  آخر 24 ساعة: {count(p.day.started)} مكالمة بدأت · {count(p.day.faults)} عطل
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

      <FaultLog faults={faults} />

      {form && (
        <Panel title={form.id ? `تعديل ${form.label}` : "مشروع جديد"} note="المفتاح بيتخزن متشفر ومش بيتعرض تاني. في التعديل، سيبه فاضي عشان المفتاح القديم يفضل زي ما هو.">
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="الاسم" hint="اسم يفرّق المشروع، مثلاً «مشروع 3». ما تكتبش فيه المفتاح.">
              <Input aria-label="اسم المشروع" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
            </Field>
            <Field label="مفتاح Gemini API" hint="من Google AI Studio ← API keys. كل مفتاح لازم يكون من مشروع جوجل مختلف: مفتاحين من نفس المشروع بيقسموا نفس الحد. بيتجرّب لوحده بعد الحفظ.">
              <Input aria-label="المفتاح" type="password" dir="ltr" autoComplete="off" value={form.apiKey} placeholder={form.id ? "سيبه فاضي عشان القديم يفضل" : ""} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} />
            </Field>
            <Field label="النوع" hint="المجاني: شروط جوجل بتسمح لها تستخدم اللي بيتبعت. المدفوع: مفيش ده.">
              <Select label="النوع" value={form.tier} onChange={(v) => setForm({ ...form, tier: v === "paid" ? "paid" : "free" })} options={[["free", "مجاني"], ["paid", "مدفوع"]]} />
            </Field>
            <Field label="أقصى مكالمات في نفس الوقت" hint="جوجل بترفض الجلسة التامنة، و5 بتسيب مكانين للأمان. 0 = المشروع ما ياخدش مكالمات جديدة.">
              <NumberInput label="أقصى مكالمات" value={form.maxCalls} onChange={(v) => setForm({ ...form, maxCalls: v })} unit="مكالمة" />
              {form.tier === "free" && Number(form.maxCalls) > 7 && <p className="text-xs text-red-700 dark:text-red-400">المشروع المجاني بيرفض التامنة، فالزيادة دي هتقع.</p>}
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
