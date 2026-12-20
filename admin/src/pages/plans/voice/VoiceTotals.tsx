import { useState } from "react";
import { trpc } from "@admin/lib/trpc";
import { LoadError, Loading } from "../../../ui/states";
import { count, usd } from "../../../ui/words";
import { Panel, PeriodPicker, Stat } from "./fields";
import { END_REASON, share } from "./helpers";

const PERIODS = [1, 7, 30, 90] as const;
const QUALITY_DAYS = (days: number): 1 | 7 | 30 => (days <= 1 ? 1 : days <= 7 ? 7 : 30);

const SPLIT = [
  ["live", "المكالمة نفسها (صوت وتفكير)", "bg-emerald-600"],
  ["tools", "المحلل والبحث", "bg-sky-600"],
  ["memory", "ملخص ما بعد المكالمة", "bg-amber-500"],
] as const;

/** Speed and trouble of the same period, from `voice.adminStats` (counts and times, never what was said). */
function Quality({ days }: { days: 1 | 7 | 30 }) {
  const stats = trpc.voice.adminStats.useQuery({ days });
  if (stats.isLoading) return <Loading />;
  if (!stats.data) return <LoadError message="ماقدرناش نجيب سرعة المكالمات." onRetry={() => stats.refetch()} />;
  const data = stats.data;
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="أول صوت بعد ما المستخدم يسكت" value={data.firstAudioMs.p50 === null ? "—" : `${count(data.firstAudioMs.p50)} مللي`} hint={`95% منها أسرع من ${data.firstAudioMs.p95 === null ? "—" : count(data.firstAudioMs.p95)} مللي`} />
        <Stat label="متوسط المكالمة" value={`${Math.round(data.averageCallSeconds)} ث`} />
        <Stat label="إعادة اتصال لكل مكالمة" value={data.reconnectsPerCall.toFixed(2)} />
        <Stat label="أدوات لكل مكالمة" value={data.toolCallsPerCall.toFixed(1)} />
      </dl>
      <div className="grid gap-4 md:grid-cols-3">
        <section>
          <h3 className="mb-1 text-sm font-semibold">المكالمات خلصت إزاي</h3>
          {data.endReasons.length === 0 ? <p className="text-xs text-muted-foreground">مفيش مكالمات.</p> : (
            <ul className="space-y-1 text-sm">
              {data.endReasons.map((row) => <li key={row.key} className="flex justify-between"><span>{END_REASON[row.key] ?? row.key}</span><span className="num">{count(row.count)}</span></li>)}
            </ul>
          )}
        </section>
        <section>
          <h3 className="mb-1 text-sm font-semibold">المشاكل</h3>
          {data.incidents.length === 0 ? <p className="text-xs text-muted-foreground">مفيش مشاكل متسجلة.</p> : (
            <ul className="space-y-1 text-sm">
              {data.incidents.map((row) => <li key={row.key} className="flex justify-between"><span dir="ltr">{row.key}</span><span className="num">{count(row.count)}</span></li>)}
            </ul>
          )}
        </section>
        <section>
          <h3 className="mb-1 text-sm font-semibold">الموديلات</h3>
          {data.models.length === 0 ? <p className="text-xs text-muted-foreground">مفيش مكالمات.</p> : (
            <ul className="space-y-1 text-sm">
              {data.models.map((row) => <li key={row.key} className="flex justify-between gap-2"><span dir="ltr" className="truncate">{row.key}</span><span className="num shrink-0">{count(row.count)} مكالمة · {usd(row.costUsd)}</span></li>)}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

/** The assistant on a call, or the calls before them (decision 0085). */
const PERSONA_LABEL: Record<string, string> = { loji: "لوجي", hazem: "حازم", before: "قبل لوجي وحازم" };

/** Totals of the live call over a period: calls, callers, minutes, tokens and the exact USD, split by where it went. */
export function VoiceTotals() {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const totals = trpc.voice.adminTotals.useQuery({ days });
  const data = totals.data;
  const rows = data ? [...data.perDay].reverse() : [];

  return (
    <div className="space-y-4">
      <Panel
        title="الإجماليات"
        note="الأرقام من سجل المكالمات نفسه: التكلفة محسوبة من توكنز جوجل بسعرها المنشور، ومفيش كلام مستخدم بيتخزن أو بيظهر هنا."
        actions={<PeriodPicker value={days} options={PERIODS} onChange={setDays} />}
      >
        {totals.isLoading ? <Loading /> : !data ? <LoadError message="ماقدرناش نجيب إجماليات المكالمات." onRetry={() => totals.refetch()} /> : (
          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Stat label="مكالمات" value={count(data.calls)} />
              <Stat label="ناس اتكلموا" value={count(data.callers)} />
              <Stat label="دقايق" value={count(data.minutes)} />
              <Stat label="توكنز" value={count(data.tokens)} />
              <Stat label="التكلفة بالدولار" value={usd(data.usd.total)} />
              <Stat label="تكلفة الدقيقة" value={data.minutes > 0 ? usd(data.usdPerMinute) : "—"} />
            </dl>

            <div>
              <h3 className="mb-2 text-sm font-semibold">التكلفة راحت فين</h3>
              {data.usd.total > 0 ? (
                <>
                  <div className="flex h-2.5 overflow-hidden rounded-full bg-muted" role="img" aria-label="تقسيم التكلفة">
                    {SPLIT.map(([key, , color]) => <div key={key} className={color} style={{ width: `${share(data.usd[key], data.usd.total)}%` }} />)}
                  </div>
                  <ul className="mt-2 grid gap-2 text-sm sm:grid-cols-3">
                    {SPLIT.map(([key, label, color]) => (
                      <li key={key} className="flex items-center gap-2">
                        <span className={`size-2.5 rounded-full ${color}`} aria-hidden />
                        <span className="flex-1">{label}</span>
                        <span className="num font-semibold">{usd(data.usd[key])}</span>
                        <span className="num text-xs text-muted-foreground">{share(data.usd[key], data.usd.total)}%</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : <p className="text-sm text-muted-foreground">مفيش تكلفة في الفترة دي.</p>}
            </div>

            <div>
              <h3 className="mb-2 text-sm font-semibold">لكل مساعد</h3>
              <p className="mb-2 text-xs text-muted-foreground">تكلفة دقيقة كل مساعد قصاد المكالمات اللي قبله (قرار 0085: الزيادة متعديش 3%).</p>
              {data.perPersona.length === 0 ? <p className="text-sm text-muted-foreground">مفيش مكالمات في الفترة دي.</p> : (
                <ul className="grid gap-2 text-sm sm:grid-cols-3">
                  {data.perPersona.map((row) => (
                    <li key={row.persona} className="rounded-lg border p-3">
                      <div className="font-semibold">{PERSONA_LABEL[row.persona] ?? row.persona}</div>
                      <div className="num text-muted-foreground">{count(row.calls)} مكالمة · {count(row.minutes)} دقيقة</div>
                      <div className="num font-semibold">{row.minutes > 0 ? `${usd(row.usdPerMinute)} للدقيقة` : "—"}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h3 className="mb-2 text-sm font-semibold">يوم بيوم</h3>
              {rows.length === 0 ? <p className="text-sm text-muted-foreground">مفيش مكالمات في الفترة دي.</p> : (
                <div className="max-h-72 overflow-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-muted/60 text-muted-foreground">
                      <tr>{["اليوم", "مكالمات", "دقايق", "توكنز", "التكلفة"].map((head) => <th key={head} scope="col" className="px-3 py-2 text-start font-medium">{head}</th>)}</tr>
                    </thead>
                    <tbody className="divide-y">
                      {rows.map((row) => (
                        <tr key={row.day}>
                          <td className="num px-3 py-1.5" dir="ltr" style={{ textAlign: "right" }}>{row.day}</td>
                          <td className="num px-3 py-1.5">{count(row.calls)}</td>
                          <td className="num px-3 py-1.5">{count(Math.round(row.seconds / 6) / 10)}</td>
                          <td className="num px-3 py-1.5">{count(row.tokens)}</td>
                          <td className="num px-3 py-1.5 font-semibold">{usd(row.usd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </Panel>

      <Panel title="سرعة المكالمات والمشاكل" note={days > 30 ? "لحد آخر 30 يوم (أقصى فترة للوحة السرعة)." : undefined}>
        <Quality days={QUALITY_DAYS(days)} />
      </Panel>
    </div>
  );
}
