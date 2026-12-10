import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { Badge } from "@admin/kit/badge";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { trpc, type RouterOutputs } from "@admin/lib/trpc";
import { LoadError, Loading } from "../../../ui/states";
import { PLATFORM, count, dayTime, usd, word } from "../../../ui/words";
import { Panel, PeriodPicker, Select } from "./fields";
import { END_REASON, STATUS, clock, parsePerson } from "./helpers";

type Call = RouterOutputs["voice"]["adminCalls"]["calls"][number];

const PERIODS = [1, 7, 30, 90] as const;
const PAGE = 25;

/** What one call cost, part by part, as the server worked it out. */
function CostSplit({ call }: { call: Call }) {
  const parts = [
    ["المكالمة نفسها (صوت وتفكير)", call.cost.liveUsd],
    ["المحلل والبحث", call.cost.toolsUsd],
    ["ملخص ما بعد المكالمة", call.cost.memoryUsd],
  ] as const;
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-4">
      {parts.map(([label, value]) => (
        <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="num font-semibold">{usd(value)}</dd></div>
      ))}
      <div><dt className="text-xs text-muted-foreground">الإجمالي</dt><dd className="num font-bold">{usd(call.cost.totalUsd)}</dd></div>
      <div><dt className="text-xs text-muted-foreground">الجهاز</dt><dd>{word(PLATFORM, call.client)}</dd></div>
      <div><dt className="text-xs text-muted-foreground">الحالة</dt><dd>{STATUS[call.status] ?? call.status}</dd></div>
      <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">رقم المكالمة</dt><dd dir="ltr" className="select-all text-end text-xs">{call.id}</dd></div>
    </dl>
  );
}

/** Every call with what it cost: filter by person, page through older ones, open a row for the cost split. */
export function VoiceCallsTable({ initialUser }: { initialUser?: string }) {
  const start = parsePerson(initialUser);
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const [userType, setUserType] = useState<"local" | "oauth">(start?.type ?? "local");
  const [userId, setUserId] = useState(start ? String(start.id) : "");
  const [applied, setApplied] = useState(start ? { userId: start.id, userType: start.type } : undefined);
  // The `before` of each page already visited: page 0 has none.
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [open, setOpen] = useState<string | null>(null);
  const page = cursors.length - 1;
  const calls = trpc.voice.adminCalls.useQuery({ days, user: applied, before: cursors[page], limit: PAGE });

  const restart = () => { setCursors([undefined]); setOpen(null); };
  const apply = () => {
    const id = Number(userId.trim());
    setApplied(Number.isInteger(id) && id > 0 ? { userId: id, userType } : undefined);
    restart();
  };
  const clear = () => { setUserId(""); setApplied(undefined); restart(); };
  const next = calls.data?.nextBefore;

  return (
    <Panel
      title="كل مكالمة بتكلفتها"
      note="الأحدث الأول. اضغط على أي مكالمة تشوف تقسيم تكلفتها. الباقة مش متسجلة مع المكالمة، افتح صفحة الشخص تشوفها."
      actions={<PeriodPicker value={days} options={PERIODS} onChange={(value) => { setDays(value); restart(); }} />}
    >
      <form className="mb-3 flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); apply(); }}>
        <label className="space-y-1 text-xs text-muted-foreground">نوع الحساب
          <Select label="نوع الحساب" value={userType} onChange={(value) => setUserType(value === "oauth" ? "oauth" : "local")} options={[["local", "رقم تليفون"], ["oauth", "حساب Google"]]} />
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">رقم المستخدم
          <Input dir="ltr" inputMode="numeric" className="w-32" value={userId} onChange={(event) => setUserId(event.target.value.replace(/\D/g, ""))} />
        </label>
        <Button type="submit" size="sm" variant="outline">فلتر</Button>
        {applied && <Button type="button" size="sm" variant="ghost" onClick={clear}>إلغاء فلتر الشخص ×</Button>}
      </form>

      {calls.isLoading ? <Loading /> : !calls.data ? <LoadError message="ماقدرناش نجيب المكالمات." onRetry={() => calls.refetch()} /> : (
        <>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[980px] text-sm">
              <thead className="bg-muted/50 text-muted-foreground">
                <tr>
                  {["الوقت", "مين", "الموديل", "المدة", "أدوار", "أدوات", "تحليلات", "بحث", "توكنز", "التكلفة", "خلصت إزاي"].map((head) => (
                    <th key={head} scope="col" className="px-3 py-2.5 text-start font-medium whitespace-nowrap">{head}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {calls.data.calls.length === 0 ? (
                  <tr><td colSpan={11} className="px-3 py-8 text-center text-muted-foreground">مفيش مكالمات في الفترة والفلتر دول.</td></tr>
                ) : calls.data.calls.map((call) => (
                  <Fragment key={call.id}>
                    <tr className="cursor-pointer border-t hover:bg-muted/40" aria-expanded={open === call.id} onClick={() => setOpen(open === call.id ? null : call.id)}>
                      <td className="px-3 py-2 whitespace-nowrap">{dayTime(call.startedAt)}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <Link className="hover:underline" to={`/people/${call.user.userType}/${call.user.userId}`} onClick={(event) => event.stopPropagation()}>
                          <span className="num">{call.user.userType === "oauth" ? "G" : "ت"}-{call.user.userId}</span>
                        </Link>
                      </td>
                      <td className="px-3 py-2" dir="ltr" style={{ textAlign: "right" }}>{call.model}</td>
                      <td className="num px-3 py-2">{clock(call.billedSeconds)}</td>
                      <td className="num px-3 py-2">{count(call.turns)}</td>
                      <td className="num px-3 py-2">{count(call.toolCalls)}</td>
                      <td className="num px-3 py-2">{count(call.analyses)}</td>
                      <td className="num px-3 py-2">{count(call.searches)}</td>
                      <td className="num px-3 py-2">{count(call.tokens)}</td>
                      <td className="num px-3 py-2 font-bold" title={`المكالمة ${usd(call.cost.liveUsd)} · المحلل والبحث ${usd(call.cost.toolsUsd)} · الملخص ${usd(call.cost.memoryUsd)}`}>{usd(call.cost.totalUsd)}</td>
                      <td className="px-3 py-2">
                        {call.status === "live" || call.status === "reconnecting" ? <Badge variant="secondary">{STATUS[call.status]}</Badge> : (
                          <>
                            {call.endReason ? (END_REASON[call.endReason] ?? call.endReason) : "—"}
                            {call.status === "failed" && <Badge variant="destructive" className="ms-2">فشلت</Badge>}
                          </>
                        )}
                      </td>
                    </tr>
                    {open === call.id && (
                      <tr className="border-t bg-muted/30"><td colSpan={11} className="px-3 py-3"><CostSplit call={call} /></td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center gap-2">
            {page > 0 && <Button variant="outline" size="sm" onClick={() => { setCursors(cursors.slice(0, -1)); setOpen(null); }}>الأحدث</Button>}
            {next && <Button variant="outline" size="sm" onClick={() => { setCursors([...cursors, next]); setOpen(null); }}>الأقدم</Button>}
            <span className="text-xs text-muted-foreground">صفحة {page + 1}</span>
          </div>
        </>
      )}
    </Panel>
  );
}
