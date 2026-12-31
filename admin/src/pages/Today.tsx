import { Link } from "react-router-dom";
import { CheckCircle2, CircleAlert, KeyRound, MessageSquare, Sparkles, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@admin/kit/button";
import { trpc } from "@admin/lib/trpc";
import { LoadError, Loading, PageHeader } from "../ui/states";

const REFUSAL_LABELS: Record<string, string> = {
  daily_recordings: "حد اليوم",
  monthly_recordings: "حد الشهر",
  recording_tokens: "توكنز التسجيل",
  feature_parse: "الميزة مقفولة",
};

const n = (value: number | null | undefined) => (value === null || value === undefined ? "—" : value.toLocaleString("en-US"));

function ago(iso: string | null): string {
  if (!iso) return "";
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "دلوقتي";
  if (minutes < 60) return `من ${minutes} دقيقة`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `من ${hours} ساعة`;
  return `من ${Math.round(hours / 24)} يوم`;
}

function Metric({ label, value, note, tone = "neutral" }: { label: string; value: string; note?: string; tone?: "neutral" | "good" | "warn" | "bad" }) {
  const toneClass = {
    neutral: "text-muted-foreground",
    good: "text-emerald-700 dark:text-emerald-400",
    warn: "text-amber-700 dark:text-amber-400",
    bad: "text-red-700 dark:text-red-400",
  }[tone];
  return (
    <div className="rounded-xl border bg-background p-4">
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="num mt-1 text-3xl font-bold">{value}</div>
      {note && <div className={`mt-1 text-xs ${toneClass}`}>{note}</div>}
    </div>
  );
}

/** What the server told the admins (late jobs, failing checks, stopped banks), newest first; opening marks them read. */
function Alerts() {
  const utils = trpc.useUtils();
  const alerts = trpc.adminConsole.alerts.useQuery(undefined, { refetchInterval: 60_000 });
  const read = trpc.adminConsole.markAlertsRead.useMutation({ onSuccess: () => void utils.adminConsole.alerts.invalidate() });
  const rows = alerts.data ?? [];
  if (!rows.length) return null;
  const unread = rows.filter((row) => !row.isRead).length;
  return (
    <section className="mt-6 rounded-xl border bg-background p-4" aria-labelledby="alerts">
      <div className="flex items-center justify-between gap-2">
        <h2 id="alerts" className="font-bold">التنبيهات{unread ? ` (${unread} جديد)` : ""}</h2>
        {unread > 0 && <Button size="sm" variant="ghost" disabled={read.isPending} onClick={() => read.mutate()}>اتقرت كلها</Button>}
      </div>
      <ul className="mt-2 divide-y text-sm">
        {rows.slice(0, 8).map((row) => (
          <li key={row.id} className={`py-2 ${row.isRead ? "text-muted-foreground" : ""}`}>
            <div className="flex flex-wrap justify-between gap-2"><b>{row.title}</b><span className="text-xs text-muted-foreground">{ago(row.createdAt)}</span></div>
            <div>{row.body}</div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Task({ icon, text, action }: { icon: ReactNode; text: string; action?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 border-b py-3 last:border-b-0">
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 text-sm">{text}</span>
      {action}
    </li>
  );
}

/** The home page: what happened today, what needs the admin, and whether the system is really up. */
export function Today() {
  const today = trpc.adminConsole.today.useQuery(undefined, { refetchInterval: 5 * 60_000, refetchIntervalInBackground: false });
  const jobs = trpc.adminConsole.jobs.useQuery(undefined, { refetchInterval: 5 * 60_000, refetchIntervalInBackground: false });
  const status = trpc.adminConsole.status.useQuery(undefined, { refetchInterval: 5 * 60_000, refetchIntervalInBackground: false });

  if (today.isLoading) return <Loading />;
  if (!today.data) return <LoadError message="ماقدرناش نجيب أرقام النهارده." onRetry={() => today.refetch()} />;
  const d = today.data;

  const change =
    d.recordedToday !== null && d.recordedYesterday ? Math.round(((d.recordedToday - d.recordedYesterday) / d.recordedYesterday) * 100) : null;
  const costShare = d.aiCostToday !== null && d.aiDailyCapUsd > 0 ? d.aiCostToday / d.aiDailyCapUsd : null;
  const captureShare =
    d.captureCostToday !== null && d.captureDailyCapUsd !== null && d.captureDailyCapUsd > 0
      ? d.captureCostToday / d.captureDailyCapUsd
      : null;
  const voiceShare = d.voiceCostToday !== null && d.voiceDailyCapUsd > 0 ? d.voiceCostToday / d.voiceDailyCapUsd : null;
  const failShare = d.callsHour && d.failedCallsHour !== null ? d.failedCallsHour / d.callsHour : 0;

  const tasks: ReactNode[] = [];
  if (d.openTickets) {
    tasks.push(
      <Task
        key="tickets"
        icon={<MessageSquare className="size-5 text-red-600" aria-hidden />}
        text={`${d.openTickets} تذكرة دعم من غير رد، أقدمها ${ago(d.oldestTicketAt)}`}
        action={
          <Button asChild size="sm" variant="outline">
            <Link to="/support">رد</Link>
          </Button>
        }
      />,
    );
  }
  if (failShare >= 0.05) {
    tasks.push(
      <Task
        key="ai-failing"
        icon={<Sparkles className="size-5 text-amber-600" aria-hidden />}
        text={`${Math.round(failShare * 100)}% من نداءات الذكاء فشلت في آخر ساعة (${n(d.failedCallsHour)} من ${n(d.callsHour)})`}
        action={
          <Button asChild size="sm" variant="outline">
            <Link to="/ai/calls">شوف النداءات</Link>
          </Button>
        }
      />,
    );
  }
  if (d.unpricedCallsDay) {
    tasks.push(
      <Task
        key="ai-unpriced"
        icon={<CircleAlert className="size-5 text-amber-600" aria-hidden />}
        text={`${n(d.unpricedCallsDay)} نداء ذكاء في آخر يوم لموديل من غير سعر — تكلفتهم بتتحسب $0 ومش بتدخل في السقف`}
        action={
          <Button asChild size="sm" variant="outline">
            <Link to="/ai/setup">حدّد السعر</Link>
          </Button>
        }
      />,
    );
  }
  if (d.unresolvedKeyErrors) {
    tasks.push(
      <Task
        key="keys"
        icon={<KeyRound className="size-5 text-amber-600" aria-hidden />}
        text={`${d.unresolvedKeyErrors} خطأ في مفاتيح الموصلات لسه ما اتحلش`}
        action={
          <Button asChild size="sm" variant="outline">
            <Link to="/ai/connectors">شوف الموصلات</Link>
          </Button>
        }
      />,
    );
  }
  if (d.recordingRefusalsDay && d.recordingRefusalsDay.total > 0) {
    const breakdown = Object.entries(d.recordingRefusalsDay.byReason)
      .map(([reason, total]) => `${REFUSAL_LABELS[reason] ?? reason}: ${n(total)}`)
      .join("، ");
    tasks.push(
      <Task
        key="recording-refusals"
        icon={<CircleAlert className="size-5 text-amber-600" aria-hidden />}
        text={`${n(d.recordingRefusalsDay.total)} تسجيل ذكي اترفض في آخر 24 ساعة (${breakdown})`}
        action={
          <Button asChild size="sm" variant="outline">
            <Link to="/people">افتح الناس</Link>
          </Button>
        }
      />,
    );
  }
  if (costShare !== null && costShare >= 0.8) {
    tasks.push(
      <Task
        key="cost"
        icon={<CircleAlert className="size-5 text-amber-600" aria-hidden />}
        text={`تكلفة الذكاء العامة النهارده وصلت ${Math.round(costShare * 100)}% من السقف. لو وصلت 100% المساعد والتسجيل هيقفوا لحد نص الليل.`}
        action={
          <Button asChild size="sm" variant="outline">
            <Link to="/operations">افتح التشغيل</Link>
          </Button>
        }
      />,
    );
  }
  if (d.captureDailyCapUsd === null) {
    tasks.push(
      <Task
        key="capture-cap-invalid"
        icon={<CircleAlert className="size-5 text-red-600" aria-hidden />}
        text="سقف تكلفة رسايل البنك اليومي متسجل بقيمة غير صالحة — قراية رسايل البنك متوقفة لحد ما يتصلّح."
        action={
          <Button asChild size="sm" variant="outline">
            <Link to="/settings">راجع الإعدادات</Link>
          </Button>
        }
      />,
    );
  }
  if (captureShare !== null && captureShare >= 0.8) {
    tasks.push(
      <Task
        key="capture-cost"
        icon={<CircleAlert className="size-5 text-amber-600" aria-hidden />}
        text={`تكلفة قراية رسايل البنك النهارده وصلت ${Math.round(captureShare * 100)}% من سقفها ($${(d.captureCostToday ?? 0).toFixed(2)} من $${d.captureDailyCapUsd}).`}
        action={
          <Button asChild size="sm" variant="outline">
            <Link to="/bank-messages">افتح رسايل البنك</Link>
          </Button>
        }
      />,
    );
  }
  if (voiceShare !== null && voiceShare >= 0.8) {
    tasks.push(
      <Task
        key="voice-cost"
        icon={<CircleAlert className="size-5 text-amber-600" aria-hidden />}
        text={`تكلفة مكالمات الصوت النهارده وصلت ${Math.round(voiceShare * 100)}% من سقفها ($${(d.voiceCostToday ?? 0).toFixed(2)} من $${d.voiceDailyCapUsd}).`}
        action={
          <Button asChild size="sm" variant="outline">
            <Link to="/operations">افتح التشغيل</Link>
          </Button>
        }
      />,
    );
  }

  const brokenChecks = (status.data?.checks ?? []).filter((check) => check.state === "fail");
  if (brokenChecks.length) {
    tasks.unshift(
      <Task
        key="status"
        icon={<XCircle className="size-5 text-red-600" aria-hidden />}
        text={`${brokenChecks.length} حاجة واقفة في السيرفر`}
        action={<Button asChild size="sm" variant="outline"><Link to="/status">شوف إيه</Link></Button>}
      />,
    );
  }
  const troubled = (jobs.data?.jobs ?? []).filter((job) => job.late || job.lastStatus === "failed");
  if (troubled.length) {
    tasks.push(
      <Task
        key="jobs"
        icon={<CircleAlert className="size-5 text-amber-600" aria-hidden />}
        text={`${troubled.length} مهمة في الخلفية متأخرة أو بتقع`}
        action={<Button asChild size="sm" variant="outline"><Link to="/operations">افتح التشغيل</Link></Button>}
      />,
    );
  }

  const up = (ok: boolean | null, label: string) =>
    ok === null ? null : (
      <span className={`inline-flex items-center gap-1.5 ${ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}>
        {ok ? <CheckCircle2 className="size-4" aria-hidden /> : <XCircle className="size-4" aria-hidden />}
        {label} {ok ? "شغالة" : "واقفة"}
      </span>
    );

  return (
    <div>
      <PageHeader
        title="النهارده"
        description="الأرقام دي من العمليات اللي اتسجلت فعلاً (بحسب يوم التسجيل)، مش من مرات فتح التطبيق. بتتحدث كل 5 دقايق."
      />

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="أرقام النهارده">
        <Metric
          label="سجّلوا النهارده"
          value={n(d.recordedToday)}
          note={change === null ? "مفيش أرقام امبارح للمقارنة" : `${change >= 0 ? "+" : ""}${change}% عن امبارح`}
          tone={change === null ? "neutral" : change >= 0 ? "good" : "warn"}
        />
        <Metric label="سجّلوا الأسبوع ده" value={n(d.recordedWeek)} note={`حسابات جديدة: ${n(d.signupsWeek)}`} />
        <Metric
          label="رجعوا بعد أسبوع"
          value={d.returnedPercent === null ? "—" : `${d.returnedPercent}%`}
          note="من اللي سجّلوا الأسبوع اللي فات ورجعوا سجّلوا تاني"
          tone={d.returnedPercent === null ? "neutral" : d.returnedPercent >= 40 ? "good" : "warn"}
        />
        <Metric
          label="تكلفة الذكاء العامة النهارده"
          value={d.aiCostToday === null ? "—" : `$${d.aiCostToday.toFixed(2)}`}
          note={d.aiDailyCapUsd > 0 ? `من سقف $${d.aiDailyCapUsd} (من غير رسايل البنك والمكالمات)` : "من غير سقف يومي"}
          tone={costShare === null ? "neutral" : costShare >= 0.8 ? "bad" : "good"}
        />
        <Metric
          label="تكلفة رسايل البنك النهارده"
          value={d.captureCostToday === null ? "—" : `$${d.captureCostToday.toFixed(2)}`}
          note={
            d.captureDailyCapUsd === null
              ? "قيمة السقف غير صالحة — راجع الإعدادات"
              : d.captureDailyCapUsd > 0
                ? `من سقف $${d.captureDailyCapUsd}`
                : "من غير سقف يومي"
          }
          tone={d.captureDailyCapUsd === null ? "bad" : captureShare === null ? "neutral" : captureShare >= 0.8 ? "bad" : "good"}
        />
        <Metric
          label="تكلفة مكالمات الصوت النهارده"
          value={d.voiceCostToday === null ? "—" : `$${d.voiceCostToday.toFixed(2)}`}
          note={d.voiceDailyCapUsd > 0 ? `من سقف $${d.voiceDailyCapUsd}` : "من غير سقف يومي"}
          tone={voiceShare === null ? "neutral" : voiceShare >= 0.8 ? "bad" : "good"}
        />
        <Metric label="مشتركين نشطين من المتاجر" value={n(d.activeStoreSubs)} />
        <Metric label="تذاكر دعم مفتوحة" value={n(d.openTickets)} tone={d.openTickets ? "warn" : "good"} note={d.openTickets ? ago(d.oldestTicketAt) : "مفيش حد مستني"} />
        <Metric
          label="نداءات الذكاء آخر ساعة"
          value={n(d.callsHour)}
          note={d.callsHour ? `فشل منها ${n(d.failedCallsHour)}` : d.latestAiCallAt ? `آخر نداء ${ago(d.latestAiCallAt)}` : "مفيش نداءات لسه"}
          tone={failShare >= 0.05 ? "bad" : "neutral"}
        />
      </section>

      <section className="mt-6 rounded-xl border bg-background p-4" aria-labelledby="needs-you">
        <h2 id="needs-you" className="mb-1 font-bold">
          محتاج تدخلك
        </h2>
        {tasks.length ? (
          <ul>{tasks}</ul>
        ) : (
          <p className="py-3 text-sm text-muted-foreground">مفيش حاجة مستنياك دلوقتي.</p>
        )}
      </section>

      <Alerts />

      <section className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border bg-background p-4 text-sm" aria-label="حالة السيستم">
        {up(d.health.database, "قاعدة البيانات")}
        {up(d.health.redis, "الذاكرة السريعة (Redis)")}
        {d.health.redis === null && <span className="text-muted-foreground">الذاكرة السريعة (Redis) مش متوصلة في الإعداد ده</span>}
        <span className="text-muted-foreground">آخر فحص: {ago(d.checkedAt)}</span>
      </section>
    </div>
  );
}
