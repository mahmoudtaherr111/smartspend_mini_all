import { Badge } from "@admin/kit/badge";
import { trpc } from "@admin/lib/trpc";
import { LoadError, Loading } from "../../../ui/states";
import { PLAN, count, usd, word } from "../../../ui/words";
import { BLOCKED, clock } from "./helpers";

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-muted/40 p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="num font-bold">{value}</dd>
    </div>
  );
}

/** «used / limit», where a limit of 0 means none. */
const ofLimit = (used: string, limit: number, unit = "") => `${used} / ${limit > 0 ? `${count(limit)}${unit}` : "من غير حد"}`;

/**
 * One person's limits as the call sees them now: their plan's limits with their exception on top, and what they have
 * used (`voice.adminUserLimits`). Shown beside the exception form and on the person's page.
 */
export function UserLimits({ userId, userType, plan }: { userId: number; userType: "local" | "oauth"; plan?: string }) {
  const limits = trpc.voice.adminUserLimits.useQuery({ userId, userType, plan });
  if (limits.isLoading) return <Loading />;
  if (!limits.data) return <LoadError message="ماقدرناش نجيب حدود المكالمة للشخص ده." onRetry={() => limits.refetch()} />;
  const e = limits.data.entitlements;
  const minutesUsed = Math.round(e.usedSecondsThisMonth / 6) / 10;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge>{word(PLAN, e.plan)}</Badge>
        {e.blockedReason ? <Badge variant="destructive">{BLOCKED[e.blockedReason] ?? e.blockedReason}</Badge> : <Badge variant="secondary">يقدر يكلّم دلوقتي</Badge>}
        {e.override && <Badge variant="outline">عنده استثناء</Badge>}
        {e.override?.note && <span className="text-xs text-muted-foreground">{e.override.note}</span>}
      </div>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Line label="دقايق الشهر" value={ofLimit(count(minutesUsed), e.minutesPerMonth, " دقيقة")} />
        <Line label="أطول مكالمة" value={`${clock(e.maxCallSeconds)} (${count(e.maxCallSeconds)} ث)`} />
        <Line label="مكالمات النهارده" value={ofLimit(count(e.callsToday), e.callsPerDay)} />
        <Line label="تكلفة النهارده" value={`${usd(e.spentTodayUsd)} / ${e.dailyCostCapUsd > 0 ? usd(e.dailyCostCapUsd) : "من غير سقف"}`} />
        <Line label="تكلفة الشهر" value={`${usd(e.spentMonthUsd)} / ${e.monthlyCostCapUsd > 0 ? usd(e.monthlyCostCapUsd) : "من غير سقف"}`} />
        <Line label="توكنز الشهر" value={ofLimit(count(e.tokensThisMonth), e.monthlyTokenCap)} />
        <Line label="أعلى تحليل" value={`${e.analysis.maxLevel === "off" ? "مقفول" : e.analysis.maxLevel} · ${count(e.analysis.perCall)} في المكالمة`} />
        <Line label="بحث في اليوم" value={count(e.searchesPerDay)} />
        <Line label="الموديل" value={e.model} />
      </dl>
    </div>
  );
}
