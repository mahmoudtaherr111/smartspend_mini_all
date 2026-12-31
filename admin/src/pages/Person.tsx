import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@admin/kit/badge";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { Label } from "@admin/kit/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@admin/kit/select";
import { trpc } from "@admin/lib/trpc";
import { westernDigits } from "../../../contracts/arabic-text";
import { Confirm } from "../ui/Confirm";
import { LoadError, Loading } from "../ui/states";
import { UserLimits } from "./plans/voice/UserLimits";
import {
  ACCOUNT,
  CHANNEL,
  PLAN,
  PLATFORM,
  ROLE,
  SOURCE,
  STORE,
  SUBSCRIPTION,
  TICKET,
  count,
  day,
  dayTime,
  money,
  usd,
  word,
} from "../ui/words";
import { Learned } from "./rules/Rules";

function Section({ title, children, note }: { title: string; children: ReactNode; note?: string }) {
  return (
    <section className="rounded-xl border bg-background p-4">
      <h2 className="font-bold">{title}</h2>
      {note && <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-lg bg-muted/50 p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="num mt-0.5 font-bold">{value}</div>
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

const GRANT_DURATIONS: [string, string][] = [
  ["7", "7 أيام (تجربة)"],
  ["14", "14 يوم (تجربة)"],
  ["30", "30 يوم (شهر)"],
  ["365", "سنة كاملة"],
  ["3650", "مفتوح (10 سنين)"],
];

const REFUSAL_REASON: Record<string, string> = {
  daily_recordings: "حد التسجيلات اليومية",
  monthly_recordings: "حد التسجيلات الشهرية",
  recording_tokens: "توكنز التسجيل الذكي",
  feature_parse: "التسجيل الذكي مقفول",
};

const CAPTURE_HEALTH: Record<string, string> = {
  ok: "شغال",
  asleep: "الخدمة نايمة",
  silent: "ساكت",
  permission_lost: "الصلاحية اتشالت",
  revoked: "ملغي",
  unknown: "مش معروف",
};

function formatCaptureHealth(health: unknown): string {
  if (typeof health === "string") return CAPTURE_HEALTH[health] ?? health;
  if (health && typeof health === "object") {
    const report = health as { access?: unknown; notifications?: unknown; waiting?: unknown; listenerSeenAt?: unknown };
    if (report.access === false) return "الصلاحية اتشالت";
    if (typeof report.listenerSeenAt === "string") {
      const seen = Date.parse(report.listenerSeenAt);
      if (Number.isFinite(seen) && Date.now() - seen > 24 * 60 * 60 * 1000) return "الخدمة نايمة";
    }
    if (report.access === true) return "شغال";
  }
  return "مش معروف";
}

const PLAN_RANK: Record<string, number> = { free: 0, pro: 1, ultra: 2 };

type Pending =
  | { kind: "plan"; value: string }
  | { kind: "role"; value: string }
  | { kind: "limit"; scope: "general" | "recording"; value: number | null }
  | { kind: "reset" }
  | { kind: "delete" }
  | null;

/** One person, everything about them, and every action an admin may take on their account. */
export function Person() {
  const params = useParams();
  const navigate = useNavigate();
  const type = params.type === "oauth" ? "oauth" : "local";
  const id = Number(params.id);
  const utils = trpc.useUtils();
  const person = trpc.adminConsole.person.useQuery({ type, id }, { enabled: id > 0 });
  const [pending, setPending] = useState<Pending>(null);
  const [grantDays, setGrantDays] = useState("30");
  const [clearOverridesOnPlanChange, setClearOverridesOnPlanChange] = useState(true);
  const [limit, setLimit] = useState("");
  const [recordingLimit, setRecordingLimit] = useState("");

  const done = (message: string) => {
    toast.success(message);
    setPending(null);
    void utils.adminConsole.person.invalidate({ type, id });
    void utils.adminConsole.searchPeople.invalidate();
    void utils.adminConsole.today.invalidate();
  };
  const failed = (error: { message: string }) => toast.error(error.message);
  const setPlan = trpc.admin.updateUserPlanV2.useMutation({ onSuccess: () => done("الباقة اتغيرت"), onError: failed });
  const setRole = trpc.admin.updateUserRole.useMutation({ onSuccess: () => done("الصلاحية اتغيرت"), onError: failed });
  const setTokenLimit = trpc.admin.setUserTokenLimit.useMutation({
    onSuccess: (_res, vars) => {
      if (vars.scope === "recording") setRecordingLimit("");
      else setLimit("");
      done(vars.monthlyTokenLimit === null ? "رجع لحد الباقة" : "حد الذكاء اتحفظ");
    },
    onError: failed,
  });
  const resetTokens = trpc.admin.resetUserTokens.useMutation({ onSuccess: () => done("استهلاك الذكاء اتصفّر"), onError: failed });
  const revoke = trpc.admin.revokeSession.useMutation({ onSuccess: () => done("الجهاز اتسجل خروجه"), onError: failed });
  const remove = trpc.admin.deleteUser.useMutation({
    onSuccess: () => {
      toast.success("الحساب اتمسح");
      navigate("/people");
    },
    onError: failed,
  });

  if (person.isLoading) return <Loading />;
  if (person.data === null) return <LoadError message="الحساب ده مش موجود، يمكن اتمسح." onRetry={() => navigate("/people")} />;
  if (!person.data) return <LoadError message="ماقدرناش نجيب بيانات الحساب." onRetry={() => person.refetch()} />;
  const p = person.data;
  const busy = setPlan.isPending || setRole.isPending || setTokenLimit.isPending || resetTokens.isPending || remove.isPending;
  const who = { userId: p.id, userType: p.type };

  return (
    <div className="space-y-4">
      <Link to="/people" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowRight className="size-4" aria-hidden />
        كل الناس
      </Link>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold">{p.name || "من غير اسم"}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {word(ACCOUNT, p.type)} · <span dir="ltr">{p.contact ?? "—"}</span> · سجّل {day(p.createdAt)}
          </p>
        </div>
        <div className="flex gap-2">
          <Badge>{word(PLAN, p.plan)}</Badge>
          {p.role !== "user" && <Badge variant="outline">{word(ROLE, p.role)}</Badge>}
        </div>
      </header>

      {(p.blockedReasons.length > 0 || p.recordingRefusals.total > 0) && (
        <section className="rounded-xl border border-amber-500/40 bg-amber-50/60 p-4 dark:bg-amber-950/20">
          <h2 className="font-bold text-amber-900 dark:text-amber-200">ليه مش قادر يسجّل دلوقتي</h2>
          {p.blockedReasons.length > 0 && (
            <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-amber-900 dark:text-amber-100">
              {p.blockedReasons.map((reason) => (
                <li key={reason.kind}>{reason.label}</li>
              ))}
            </ul>
          )}
          {p.recordingRefusals.total > 0 && (
            <p className="mt-2 text-xs text-amber-800 dark:text-amber-300">
              اترفض له {count(p.recordingRefusals.total)} تسجيل ذكي في آخر 7 أيام
              {p.recordingRefusals.lastReason ? ` (آخر سبب: ${REFUSAL_REASON[p.recordingRefusals.lastReason] ?? p.recordingRefusals.lastReason}` : ""}
              {p.recordingRefusals.lastAt ? `، ${dayTime(p.recordingRefusals.lastAt)}` : ""}
              {p.recordingRefusals.lastReason ? ")" : ""}.
            </p>
          )}
        </section>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Fact label="عمليات الشهر ده" value={count(p.recordedThisMonth)} />
        <Fact label="كل العمليات" value={count(p.recordedTotal)} />
        <Fact label="آخر عملية" value={day(p.lastRecordedAt)} />
        <Fact label="أيام متتالية" value={count(p.currentStreak)} />
        <Fact label="نداءات الذكاء الشهر ده" value={count(p.aiThisMonth.calls)} />
        <Fact
          label={p.aiQuota.hasCustomLimit ? "توكنز الذكاء العام الشهر ده (حد مخصص)" : "توكنز الذكاء العام الشهر ده"}
          value={`${count(p.aiQuota.used)} / ${count(p.aiQuota.limit)}`}
        />
        <Fact label="تكلفة الذكاء الشهر ده" value={usd(p.aiThisMonth.usd)} />
        <Fact label="آخر دخول" value={day(p.lastSignInAt)} />
        <Fact
          label="التسجيلات الذكية الشهر ده"
          value={`${count(p.recordingThisMonth.requests)} / ${p.recordingThisMonth.limits.monthly ? count(p.recordingThisMonth.limits.monthly) : "من غير حد"}`}
        />
        <Fact
          label={p.recordingThisMonth.hasCustomLimit ? "توكنز التسجيل الذكي (حد مخصص)" : "توكنز التسجيل الذكي"}
          value={`${count(p.recordingThisMonth.chargedTokens)} / ${count(p.recordingThisMonth.limits.tokens)}`}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Section title="آخر العمليات" note="آخر 20 عملية سجلها، بالمصدر اللي جت منه.">
          {p.recent.length === 0 ? (
            <Empty>لسه ما سجّلش أي عملية.</Empty>
          ) : (
            <ul className="divide-y text-sm">
              {p.recent.map((row) => (
                <li key={row.id} className="flex items-start gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{row.description || row.rawText || row.category}</div>
                    <div className="text-xs text-muted-foreground">
                      {row.category} · {word(SOURCE, row.source)} · {dayTime(row.date)}
                    </div>
                  </div>
                  <div className={`num shrink-0 font-bold ${row.type === "income" ? "text-emerald-700 dark:text-emerald-400" : ""}`}>
                    {row.type === "income" ? "+" : ""}
                    {money(row.amount)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="اللي التطبيق اتعلمه منه" note="من تصحيحاته وكلماته. لو محل بيتسجل غلط على طول، شيل السطر بتاعه من هنا.">
          <Learned person={{ type, id }} />
        </Section>
        <Section title="استهلاك الذكاء الشهر ده" note="كل نوع شغل والموديل اللي عمله: النداءات والتوكنز والتكلفة المتسجلة.">
          <PersonUsage type={type} id={id} />
          <div className="mt-3 flex flex-wrap gap-3 text-sm">
            <Link className="text-emerald-700 hover:underline dark:text-emerald-400" to={`/ai/classifications?person=${type}:${id}`}>كل الجمل اللي سجلها</Link>
            <Link className="text-emerald-700 hover:underline dark:text-emerald-400" to={`/ai/calls?person=${type}:${id}`}>كل نداءاته للذكاء</Link>
          </div>
        </Section>

        <Section title="المكالمات الصوتية" note="حدود المكالمة الحية للشخص ده دلوقتي: باقته واستثناؤه لو فيه، واللي استهلكه.">
          <UserLimits userId={p.id} userType={p.type} plan={p.plan ?? undefined} />
          <div className="mt-3 flex flex-wrap gap-3 text-sm">
            <Link className="text-emerald-700 hover:underline dark:text-emerald-400" to={`/plans?tab=voice&view=exceptions&user=${type}:${id}`}>تعديل استثناءه في المكالمة</Link>
            <Link className="text-emerald-700 hover:underline dark:text-emerald-400" to={`/plans?tab=voice&view=cost&user=${type}:${id}`}>كل مكالماته وتكلفتها</Link>
          </div>
        </Section>

        <Section title="آخر نداءات الذكاء" note="كل نداء بالموديل اللي رد، والتوكنز، والتكلفة.">
          {p.aiCalls.length === 0 ? (
            <Empty>مفيش نداءات ذكاء ليه لسه.</Empty>
          ) : (
            <ul className="divide-y text-sm">
              {p.aiCalls.map((call) => (
                <li key={call.id} className="flex items-start gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div>
                      {word(CHANNEL, call.channel)}
                      {((call.outcome !== undefined && call.outcome !== "ok") || (call.httpStatus !== null && call.httpStatus !== undefined && (call.httpStatus === 0 || call.httpStatus >= 400))) && (
                        <Badge variant="destructive" className="ms-2">
                          فشل
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground" dir="auto">
                      {call.provider} · {call.model} · {dayTime(call.createdAt)}
                    </div>
                  </div>
                  <div className="shrink-0 text-end text-xs">
                    <div className="num font-bold">{usd(call.usd)}</div>
                    <div className="num text-muted-foreground">
                      {count(call.input)} داخل · {count(call.output)} خارج
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="الأجهزة" note="الأجهزة اللي داخل منها دلوقتي. تسجيل خروج جهاز بيقفل جلسته فورًا.">
          {p.devices.length === 0 ? (
            <Empty>مش داخل من أي جهاز دلوقتي.</Empty>
          ) : (
            <ul className="divide-y text-sm">
              {p.devices.map((device) => (
                <li key={device.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div>{word(PLATFORM, device.platform)}</div>
                    <div className="text-xs text-muted-foreground">دخل {dayTime(device.createdAt)}</div>
                  </div>
                  <Button size="sm" variant="outline" disabled={revoke.isPending} onClick={() => revoke.mutate({ sessionId: device.id })}>
                    سجّل خروجه
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {p.captureDevices.length > 0 && (
            <p className="mt-3 text-xs text-muted-foreground">
              رسايل البنوك شغالة على:{" "}
              {p.captureDevices.map((d) => `${word(PLATFORM, d.platform)} ${d.appVersion ?? ""} (${CAPTURE_HEALTH[d.healthState] ?? formatCaptureHealth(d.health)} · آخر ظهور ${day(d.lastSeenAt)})`).join("، ")}
            </p>
          )}
        </Section>

        <Section title="رسايل البنك (الجدول الزمني)" note="الأجهزة، الموافقات، الاستهلاك، آخر الأحداث ومهام الموديل من غير نص الرسايل.">
          <CaptureTimelinePanel userId={p.id} userType={p.type} />
        </Section>

        <Section title="الاشتراك والتذاكر">
          {p.purchases.length === 0 && p.manualSubscriptions.length === 0 ? (
            <Empty>ما اشتركش من أي متجر ومالوش منحة نشطة.</Empty>
          ) : (
            <ul className="mb-3 divide-y text-sm">
              {p.purchases.map((purchase, index) => (
                <li key={`store-${index}`} className="py-2">
                  {word(STORE, purchase.store)} · {purchase.product} · {word(SUBSCRIPTION, purchase.status)} · لحد {day(purchase.expiresAt)}
                </li>
              ))}
              {p.manualSubscriptions.map((sub) => (
                <li key={`sub-${sub.id}`} className="py-2">
                  {word(STORE, sub.paymentMethod ?? "admin_grant")} · {sub.plan} · {word(SUBSCRIPTION, sub.status)} · لحد {day(sub.endDate)}
                </li>
              ))}
            </ul>
          )}
          {p.tickets.length === 0 ? (
            <Empty>ما بعتش أي تذكرة دعم.</Empty>
          ) : (
            <ul className="divide-y text-sm">
              {p.tickets.map((ticket) => (
                <li key={ticket.id} className="flex justify-between gap-3 py-2">
                  <span className="truncate">{ticket.subject}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {word(TICKET, ticket.status)} · {day(ticket.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <Section title="إجراءات على الحساب" note="كل إجراء بيتسجل في سجل الرقابة باسمك.">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label>الباقة</Label>
            <Select
              value={p.plan}
              onValueChange={(value) => {
                if (value === p.plan) return;
                setClearOverridesOnPlanChange(true);
                setPending({ kind: "plan", value });
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(PLAN).map(([value, label]) => {
                  const lockedByStore = Boolean(
                    p.activeStoreSubscription && PLAN_RANK[value] < PLAN_RANK[p.activeStoreSubscription.plan],
                  );
                  return (
                    <SelectItem key={value} value={value} disabled={lockedByStore}>
                      {label}
                      {lockedByStore ? " (أقل من اشتراك المتجر)" : ""}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
            {p.activeStoreSubscription && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                عنده اشتراك متجر ({word(STORE, p.activeStoreSubscription.store)} · {word(PLAN, p.activeStoreSubscription.plan)}) شغال لحد{" "}
                {day(p.activeStoreSubscription.expiresAt)}. المتجر هو اللي بيحدد الباقة لحد ما ينتهي أو يتلغي من هناك.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>الصلاحية</Label>
            <Select value={p.role} onValueChange={(value) => value !== p.role && setPending({ kind: "role", value })}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(ROLE).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="token-limit">حد الذكاء العام الشهري ليه (توكنز)</Label>
            <div className="flex flex-wrap gap-2">
              <Input
                id="token-limit"
                className="min-w-[140px] flex-1"
                inputMode="numeric"
                dir="ltr"
                placeholder="مثلًا 200000"
                value={limit}
                onChange={(event) => setLimit(westernDigits(event.target.value).replace(/[^\d]/g, ""))}
              />
              <Button variant="outline" disabled={!limit} onClick={() => setPending({ kind: "limit", scope: "general", value: Number(limit) })}>
                احفظ
              </Button>
              {p.aiQuota.hasCustomLimit && (
                <Button variant="ghost" disabled={busy} onClick={() => setPending({ kind: "limit", scope: "general", value: null })}>
                  رجّع لحد الباقة
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {p.aiQuota.hasCustomLimit
                ? `عنده حد مخصص دلوقتي: ${count(p.aiQuota.customLimit)} توكن.`
                : "بيستخدم حد باقته دلوقتي."}
              {" "}للإيصالات والأهداف والتقارير.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="recording-token-limit">حد التسجيل الذكي الشهري ليه (توكنز)</Label>
            <div className="flex flex-wrap gap-2">
              <Input
                id="recording-token-limit"
                className="min-w-[140px] flex-1"
                inputMode="numeric"
                dir="ltr"
                placeholder="مثلًا 250000"
                value={recordingLimit}
                onChange={(event) => setRecordingLimit(westernDigits(event.target.value).replace(/[^\d]/g, ""))}
              />
              <Button
                variant="outline"
                disabled={!recordingLimit}
                onClick={() => setPending({ kind: "limit", scope: "recording", value: Number(recordingLimit) })}
              >
                احفظ
              </Button>
              {p.recordingThisMonth.hasCustomLimit && (
                <Button variant="ghost" disabled={busy} onClick={() => setPending({ kind: "limit", scope: "recording", value: null })}>
                  رجّع لحد الباقة
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {p.recordingThisMonth.hasCustomLimit
                ? `عنده حد مخصص دلوقتي: ${count(p.recordingThisMonth.customLimit)} توكن.`
                : "بيستخدم حد باقته دلوقتي."}
              {" "}منفصل عن حد الذكاء العام.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2 md:col-span-2">
            <Button variant="outline" onClick={() => setPending({ kind: "reset" })}>
              صفّر استهلاك الذكاء
            </Button>
            <Button variant="destructive" onClick={() => setPending({ kind: "delete" })}>
              امسح الحساب
            </Button>
          </div>
        </div>
      </Section>

      <Confirm
        open={pending?.kind === "plan"}
        onOpenChange={(open) => !open && setPending(null)}
        title="تغيير الباقة"
        confirmLabel="غيّر الباقة"
        busy={busy}
        onConfirm={() =>
          pending?.kind === "plan" &&
          setPlan.mutate({
            ...who,
            plan: pending.value as "free" | "pro" | "ultra",
            ...(pending.value !== "free" ? { durationDays: Number(grantDays) } : {}),
            ...(p.aiQuota.hasCustomLimit || p.recordingThisMonth.hasCustomLimit
              ? { clearTokenOverrides: clearOverridesOnPlanChange }
              : {}),
          })
        }
      >
        <div className="space-y-3">
          <p>
            باقة {p.name || "الحساب"} هتتغير من «{word(PLAN, p.plan)}» لـ«{pending?.kind === "plan" ? word(PLAN, pending.value) : ""}» فورًا،
            من غير ما يدفع.
            {p.activeStoreSubscription
              ? ` عنده اشتراك متجر (${word(STORE, p.activeStoreSubscription.store)}) شغال لحد ${day(p.activeStoreSubscription.expiresAt)}، والمتجر هيفضل يحاسبه ويحدد باقته الأساسية لحد ما يلغي من هناك.`
              : " لو مشترك من متجر، المتجر هيفضل يحاسبه لحد ما يلغي من هناك."}
          </p>
          {(p.aiQuota.hasCustomLimit || p.recordingThisMonth.hasCustomLimit) && (
            <label className="flex items-start gap-2 rounded-md border bg-muted/40 p-2.5 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={clearOverridesOnPlanChange}
                onChange={(e) => setClearOverridesOnPlanChange(e.target.checked)}
              />
              <span>
                شيل الحدود الشخصية المخصصة للتوكنز عشان ياخد حدود باقته الجديدة تلقائي.
              </span>
            </label>
          )}
          {pending?.kind === "plan" && pending.value !== "free" && (
            <div className="space-y-1.5">
              <Label htmlFor="grant-days">مدة المنحة أو التجربة</Label>
              <select
                id="grant-days"
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                value={grantDays}
                onChange={(e) => setGrantDays(e.target.value)}
              >
                {GRANT_DURATIONS.map(([days, label]) => (
                  <option key={days} value={days}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </Confirm>
      <Confirm
        open={pending?.kind === "role"}
        onOpenChange={(open) => !open && setPending(null)}
        title="تغيير الصلاحية"
        confirmLabel="غيّر الصلاحية"
        danger={pending?.kind === "role" && pending.value === "admin"}
        typeToConfirm={pending?.kind === "role" && pending.value === "admin" ? "أدمن" : undefined}
        busy={busy}
        onConfirm={() => pending?.kind === "role" && setRole.mutate({ ...who, role: pending.value as "user" | "moderator" | "admin" })}
      >
        <p>
          صلاحية {p.name || "الحساب"} هتبقى «{pending?.kind === "role" ? word(ROLE, pending.value) : ""}».
          {pending?.kind === "role" && pending.value === "admin" && " الأدمن بيقدر يغيّر كل حاجة في الإدارة والتطبيق، بما فيها الفلوس وبيانات الناس."}
          {pending?.kind === "role" && pending.value === "moderator" && " المشرف بيرد على الدعم بس."}
        </p>
      </Confirm>
      <Confirm
        open={pending?.kind === "limit"}
        onOpenChange={(open) => !open && setPending(null)}
        title={pending?.kind === "limit" && pending.scope === "recording" ? "حد التسجيل الذكي الشهري" : "حد الذكاء العام الشهري"}
        confirmLabel={pending?.kind === "limit" && pending.value === null ? "رجّع لحد الباقة" : "احفظ الحد"}
        busy={busy}
        onConfirm={() =>
          pending?.kind === "limit" &&
          setTokenLimit.mutate({ ...who, scope: pending.scope, monthlyTokenLimit: pending.value })
        }
      >
        {pending?.kind === "limit" && pending.value === null ? (
          <p>
            الحد المخصص لـ{pending.scope === "recording" ? "التسجيل الذكي" : "الذكاء العام"} هيتشال، و{p.name || "الحساب"} هيرجع لحد باقته الحالية.
          </p>
        ) : (
          <p>
            {p.name || "الحساب"} هيقدر يستخدم لحد {pending?.kind === "limit" ? count(pending.value) : ""} توكن في الشهر لـ
            {pending?.kind === "limit" && pending.scope === "recording" ? "التسجيل الذكي" : "الذكاء العام"}، بدل حد باقته.
          </p>
        )}
      </Confirm>
      <Confirm
        open={pending?.kind === "reset"}
        onOpenChange={(open) => !open && setPending(null)}
        title="تصفير استهلاك الذكاء"
        confirmLabel="صفّر"
        busy={busy}
        onConfirm={() => resetTokens.mutate(who)}
      >
        <p>
          عداد توكنز الذكاء العام وعداد التسجيل الذكي (عدد النهارده والشهر والتوكنز) هيرجعوا صفر، فيقدر يسجّل ويستخدم الذكاء تاني لحد حدود باقته.
          التكلفة اللي اتصرفت فعلًا مش هتتمسح من السجل.
        </p>
      </Confirm>
      <Confirm
        open={pending?.kind === "delete"}
        onOpenChange={(open) => !open && setPending(null)}
        title="مسح الحساب نهائيًا"
        confirmLabel="امسح نهائيًا"
        danger
        typeToConfirm="امسح"
        busy={busy}
        onConfirm={() => remove.mutate(who)}
      >
        <p>
          كل بيانات {p.name || "الحساب"} هتتمسح نهائيًا: {count(p.recordedTotal)} عملية، ومحافظه، وأهدافه، ومحادثاته. مفيش رجوع في ده.
        </p>
      </Confirm>
    </div>
  );
}

/** One person's AI work this Cairo month, by what it was for and the model, from the cost ledger. */
function PersonUsage({ type, id }: { type: "oauth" | "local"; id: number }) {
  const usage = trpc.adminConsole.personUsage.useQuery({ type, id }, { enabled: id > 0 });
  if (usage.isLoading) return <Loading />;
  if (!usage.data) return <LoadError message="ماقدرناش نجيب الاستهلاك." onRetry={() => usage.refetch()} />;
  if (usage.data.rows.length === 0) return <Empty>مفيش استهلاك ذكاء الشهر ده.</Empty>;
  const total = usage.data.rows.reduce((sum, row) => sum + row.usd, 0);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="p-1 text-start font-normal">الشغل</th>
            <th className="p-1 text-start font-normal">الموديل</th>
            <th className="p-1 text-start font-normal">نداءات</th>
            <th className="p-1 text-start font-normal">داخل</th>
            <th className="p-1 text-start font-normal">من الكاش</th>
            <th className="p-1 text-start font-normal">خارج</th>
            <th className="p-1 text-start font-normal">التكلفة</th>
          </tr>
        </thead>
        <tbody>
          {usage.data.rows.map((row) => (
            <tr key={`${row.channel}:${row.model}`} className="border-t">
              <td className="p-1">{word(CHANNEL, row.channel)}{row.failed > 0 && <span className="text-xs text-amber-700 dark:text-amber-400"> · {count(row.failed)} فشل</span>}</td>
              <td className="p-1 text-xs" dir="ltr" style={{ textAlign: "right" }}>{row.model}</td>
              <td className="num p-1">{count(row.calls)}</td>
              <td className="num p-1">{count(row.input)}</td>
              <td className="num p-1">{count(row.cached)}</td>
              <td className="num p-1">{count(row.output)}</td>
              <td className="num p-1">{usd(row.usd)}</td>
            </tr>
          ))}
          <tr className="border-t font-bold">
            <td className="p-1" colSpan={6}>الإجمالي</td>
            <td className="num p-1">{usd(total)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** Support view of one person's bank message capture state (no message text or merchant names). */
function CaptureTimelinePanel({ userId, userType }: { userId: number; userType: "oauth" | "local" }) {
  const timeline = trpc.captureAdmin.timeline.useQuery({ userId, userType }, { enabled: userId > 0 });
  if (timeline.isLoading) return <Loading />;
  if (!timeline.data) return <LoadError message="ماقدرناش نجيب حالة رسايل البنك." onRetry={() => timeline.refetch()} />;
  const data = timeline.data;
  const latestUsage = data.usage[0];
  const hasAnything = data.devices.length > 0 || data.consents.length > 0 || data.events.length > 0 || data.jobs.length > 0;
  if (!hasAnything) return <Empty>لسه ما فعّلش رسايل البنك.</Empty>;
  return (
    <div className="space-y-3 text-sm">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Fact label="الأجهزة النشطة" value={count(data.devices.filter((d) => !d.revokedAt).length)} />
        <Fact label="حصة الشهر الحالي" value={latestUsage ? `${count(latestUsage.reserved)} / ${count(latestUsage.held)} محجوز` : "—"} />
        <Fact label="عناصر متجاهلة" value={count(data.ignored)} />
      </div>
      {data.consents.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-semibold text-muted-foreground">الموافقات</div>
          <ul className="space-y-1 text-xs">
            {data.consents.map((c) => (
              <li key={c.scope} className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1">
                <span dir="ltr">{c.scope}</span>
                <span className={c.revokedAt ? "text-red-700 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}>
                  {c.revokedAt ? `اتسحبت ${day(c.revokedAt)}` : `شغالة من ${day(c.grantedAt)}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.devices.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-semibold text-muted-foreground">أجهزة الالتقاط</div>
          <ul className="space-y-1 text-xs">
            {data.devices.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1">
                <span>
                  {word(PLATFORM, d.platform)} {d.appVersion ?? ""} · {formatCaptureHealth(d.health)}
                  {d.revokedAt ? " (ملغي)" : ""}
                </span>
                <span className="text-muted-foreground">
                  آخر إشارة: {dayTime(d.lastSignalAt)} · نبضة: {dayTime(d.lastHeartbeatAt)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.events.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-semibold text-muted-foreground">آخر {count(Math.min(data.events.length, 5))} أحداث</div>
          <ul className="divide-y text-xs">
            {data.events.slice(0, 5).map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-2 py-1">
                <span>
                  {e.sourceSlug ?? "—"} · {e.kind} · {e.status}
                  {e.autoRecorded ? " (تلقائي)" : ""}
                </span>
                <span className="text-muted-foreground">{dayTime(e.createdAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.jobs.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-semibold text-muted-foreground">آخر {count(Math.min(data.jobs.length, 5))} مهام قراية بالموديل</div>
          <ul className="divide-y text-xs">
            {data.jobs.slice(0, 5).map((j) => (
              <li key={j.id} className="flex items-center justify-between gap-2 py-1">
                <span>
                  {j.status}
                  {j.outcome ? ` · ${j.outcome}` : ""}
                  {j.attempts > 1 ? ` · ${count(j.attempts)} محاولات` : ""}
                </span>
                <span className="text-muted-foreground">{dayTime(j.createdAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
