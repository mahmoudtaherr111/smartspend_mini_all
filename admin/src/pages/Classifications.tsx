import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Badge } from "@admin/kit/badge";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { trpc, type RouterOutputs } from "@admin/lib/trpc";
import { DECISION, INPUT, MATCH, PARSED_BY, confidenceWords } from "../ui/ai-words";
import { LoadError, Loading, PageHeader } from "../ui/states";
import { ParserSettings, Quality, TrySentence, UnderstandingQuality } from "./ClassificationTools";
import { count, dayTime, money, usd, word } from "../ui/words";

const FILTERS = [
  { by: "all", label: "الكل" },
  { by: "unsure", label: "اللي التطبيق ما كانش متأكد منه" },
  { by: "corrected", label: "اللي الناس صححوه" },
  { by: "model", label: "اللي الموديل قرره" },
  { by: "rules", label: "اللي القواعد قررته" },
] as const;

const CHANNELS = [
  { value: undefined, label: "كتابة وصوت" },
  { value: "text", label: "كتابة" },
  { value: "voice", label: "صوت" },
] as const;

// One page, four tabs: every sentence first, then how well the reading is doing, a sentence to try, and its settings.
const TABS = [
  { id: "list", label: "الجمل" },
  { id: "quality", label: "الجودة" },
  { id: "try", label: "جرّب جملة" },
  { id: "settings", label: "الإعدادات" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const FAILURE: Record<string, string> = {
  rate_limited: "الحد خلص",
  auth: "المفتاح مرفوض",
  unsupported_schema: "رفض شكل الطلب",
  server: "عطل عند المزود",
  timeout: "اتأخر",
  network: "مشكلة شبكة",
  empty_response: "رد فاضي",
  truncated: "الرد اتقطع",
};

const toneClass = {
  good: "text-emerald-700 dark:text-emerald-400",
  warn: "text-amber-700 dark:text-amber-400",
  bad: "text-red-700 dark:text-red-400",
};

type Row = RouterOutputs["adminConsole"]["classifications"]["rows"][number];

/** «local:31» from the address, as the person's page links here. */
function personFrom(value: string | null): { type: "local" | "oauth"; id: number } | undefined {
  const match = /^(local|oauth):(\d+)$/.exec(value ?? "");
  return match ? { type: match[1] as "local" | "oauth", id: Number(match[2]) } : undefined;
}

/** Each sentence people recorded: how the app read it, why, and what each model call took and cost. */
export function Classifications() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((item) => item.id === params.get("tab"))?.id ?? "list") as Tab;
  const person = personFrom(params.get("person"));
  const [by, setBy] = useState<(typeof FILTERS)[number]["by"]>("all");
  const [days, setDays] = useState(7);
  const [page, setPage] = useState(1);
  const [channel, setChannel] = useState<"text" | "voice" | undefined>(undefined);
  const [modelDraft, setModelDraft] = useState("");
  const [model, setModel] = useState<string | undefined>(undefined);
  const logs = trpc.adminConsole.classifications.useQuery(
    { by, days, page, person, channel, model },
    { enabled: tab === "list" },
  );
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const reset = (change: () => void) => { change(); setPage(1); };

  return (
    <div>
      <PageHeader
        title="الجمل"
        description="كل جملة اتسجلت: التطبيق فهمها إزاي وليه، وأخدت كام توكن داخل وخارج ومن الكاش، وبكام، وكل محاولة على أنهي موديل."
      />
      <div className="mb-4 flex flex-wrap gap-1 border-b">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setParam("tab", item.id === "list" ? null : item.id)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === item.id ? "border-emerald-600 font-semibold" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {(tab === "list" || tab === "quality") && (
        <div className="mb-4 flex flex-wrap gap-2">
          {[1, 7, 30, 90].map((value) => (
            <Button key={value} size="sm" variant={days === value ? "secondary" : "ghost"} onClick={() => reset(() => setDays(value))}>
              {value === 1 ? "النهارده" : `آخر ${value} يوم`}
            </Button>
          ))}
        </div>
      )}

      {tab === "quality" && (
        <>
          <UnderstandingQuality days={Math.min(days, 30)} />
          <Quality days={Math.min(days, 30)} />
        </>
      )}
      {tab === "try" && <TrySentence />}
      {tab === "settings" && <ParserSettings open />}

      {tab === "list" && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {FILTERS.map((filter) => (
              <Button key={filter.by} size="sm" variant={by === filter.by ? "default" : "outline"} onClick={() => reset(() => setBy(filter.by))}>
                {filter.label}
              </Button>
            ))}
            <span className="mx-1 h-6 w-px bg-border" />
            {CHANNELS.map((item) => (
              <Button key={item.label} size="sm" variant={channel === item.value ? "secondary" : "ghost"} onClick={() => reset(() => setChannel(item.value))}>
                {item.label}
              </Button>
            ))}
            <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); reset(() => setModel(modelDraft.trim().length >= 2 ? modelDraft.trim() : undefined)); }}>
              <Input dir="ltr" className="h-8 w-44" placeholder="الموديل (جزء من اسمه)" value={modelDraft} onChange={(e) => setModelDraft(e.target.value)} />
              <Button type="submit" size="sm" variant="ghost">فلتر</Button>
            </form>
            {person && (
              <Badge variant="secondary" className="gap-1">
                جمل شخص واحد
                <button type="button" aria-label="شيل فلتر الشخص" className="ms-1" onClick={() => reset(() => setParam("person", null))}>×</button>
              </Badge>
            )}
          </div>

          {logs.isLoading ? (
            <Loading />
          ) : !logs.data ? (
            <LoadError message="ماقدرناش نجيب الجمل." onRetry={() => logs.refetch()} />
          ) : logs.data.rows.length === 0 ? (
            <p className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">مفيش جمل بالفلتر ده في الفترة دي.</p>
          ) : (
            <ul className="space-y-3">
              {logs.data.rows.map((row) => <SentenceRow key={row.id} row={row} />)}
            </ul>
          )}
          {logs.data && (
            <div className="mt-4 flex gap-2">
              {page > 1 && <Button variant="outline" size="sm" onClick={() => setPage(page - 1)}>الأحدث</Button>}
              {logs.data.hasMore && <Button variant="outline" size="sm" onClick={() => setPage(page + 1)}>الأقدم</Button>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SentenceRow({ row }: { row: Row }) {
  const confidence = confidenceWords(row.confidence ?? 0);
  const { usage } = row;
  const failed = usage.attempts.filter((attempt) => !attempt.ok).length;
  return (
    <li className="rounded-xl border bg-background p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 text-base font-semibold">«{row.text}»</p>
        <div className="flex flex-wrap gap-1.5">
          <Badge variant="outline">{word(PARSED_BY, row.parsedBy)}</Badge>
          <Badge variant="outline">{word(DECISION, row.decision)}</Badge>
          {usage.chatRecording && <Badge variant="outline">من الشات</Badge>}
          {row.corrected && <Badge variant="destructive">الشخص صححها</Badge>}
          {failed > 0 && <Badge variant="outline" className="text-amber-700 dark:text-amber-400">{failed} محاولة فشلت</Badge>}
        </div>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {row.userId && row.userType ? (
          <Link to={`/people/${row.userType}/${row.userId}`} className="hover:underline">{row.who || "من غير اسم"}</Link>
        ) : "—"}
        {" · "}{word(INPUT, row.channel)} · {dayTime(row.createdAt)}
        {row.timeMs ? ` · ${(row.timeMs / 1000).toFixed(1)} ثانية` : ""}
        {" · "}<span className={toneClass[confidence.tone]}>{confidence.text}</span>
      </p>
      {usage.hasTrace ? (
        <p className="mt-1 text-xs" dir="rtl">
          <span className="text-muted-foreground">التوكنز: </span>
          داخل <span className="num">{count(usage.promptTokens)}</span>
          {" · "}من الكاش <span className="num">{count(usage.cachedTokens)}</span>
          {" · "}خارج <span className="num">{count(usage.completionTokens)}</span>
          {usage.speechTokens > 0 && <> · تحويل الصوت <span className="num">{count(usage.speechTokens)}</span></>}
          {" · "}<span className="text-muted-foreground">التكلفة: </span>
          {usage.usd === null ? "موديل من غير سعر" : <span className="num">{usd(usage.usd)}</span>}
        </p>
      ) : row.tokens ? (
        <p className="mt-1 text-xs text-muted-foreground">{count(row.tokens)} توكن (التفاصيل بتتمسح بعد 30 يوم)</p>
      ) : null}
      {row.items.length > 0 && (
        <ul className="mt-3 divide-y rounded-lg border">
          {row.items.map((item, index) => (
            <li key={index} className="p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">
                  {item.category}{item.subCategory ? ` ← ${item.subCategory}` : ""}
                  {item.description ? <span className="font-normal text-muted-foreground"> · {item.description}</span> : null}
                </span>
                <span className="num font-bold">{money(item.amount)}</span>
              </div>
              {/* Only the retired pipeline stored a reason per item; the model's reading has none to show. */}
              {(item.matchKind || item.agreement > 0 || item.disagreement > 0 || item.categoryIsFallback) && (
                <div className="mt-1 text-xs">
                  <span className="text-muted-foreground">ليه: </span>
                  {item.matchKind ? word(MATCH, item.matchKind) : "—"}
                  {item.agreement > 0 && <span className="text-emerald-700 dark:text-emerald-400"> · {item.agreement} طريقة تانية قالت نفس الفئة</span>}
                  {item.disagreement > 0 && <span className="text-amber-700 dark:text-amber-400"> · {item.disagreement} طريقة قالت فئة تانية</span>}
                  {item.categoryIsFallback && <span className="text-amber-700 dark:text-amber-400"> · راحت للفئة العامة</span>}
                </div>
              )}
              {item.candidates.length > 1 && (
                <div className="mt-1 text-xs text-muted-foreground">فئات كانت محتملة: {item.candidates.join("، ")}</div>
              )}
            </li>
          ))}
        </ul>
      )}
      {(usage.attempts.length > 0 || usage.reasons.length > 0) && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {usage.attempts.length ? `المحاولات (${usage.attempts.length})` : "التفاصيل"}
          </summary>
          {usage.attempts.length > 0 && (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[560px] text-start">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="p-1 text-start font-normal">المزود والموديل</th>
                    <th className="p-1 text-start font-normal">النتيجة</th>
                    <th className="p-1 text-start font-normal">داخل</th>
                    <th className="p-1 text-start font-normal">من الكاش</th>
                    <th className="p-1 text-start font-normal">خارج</th>
                    <th className="p-1 text-start font-normal">الوقت</th>
                    <th className="p-1 text-start font-normal">التكلفة</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.attempts.map((attempt, index) => (
                    <tr key={index} className="border-t">
                      <td className="p-1" dir="ltr" style={{ textAlign: "right" }}>{attempt.provider} · {attempt.model}</td>
                      <td className="p-1">{attempt.ok ? "رد" : `${word(FAILURE, attempt.failure)}${attempt.status ? ` (${attempt.status})` : ""}`}</td>
                      <td className="num p-1">{count(attempt.promptTokens)}</td>
                      <td className="num p-1">{count(attempt.cachedTokens)}</td>
                      <td className="num p-1">{count(attempt.completionTokens)}</td>
                      <td className="num p-1">{(attempt.latencyMs / 1000).toFixed(1)} ث</td>
                      <td className="num p-1">{attempt.usd === null ? "—" : usd(attempt.usd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1 text-muted-foreground">التكلفة بأسعار الموديل الحالية.</p>
            </div>
          )}
          {usage.reasons.length > 0 && <p className="mt-1 text-muted-foreground">أسباب القرار: <span dir="ltr">{usage.reasons.join(", ")}</span></p>}
          {usage.problems.length > 0 && <p className="mt-1 text-amber-700 dark:text-amber-400">مشاكل في الرد: <span dir="ltr">{usage.problems.join(" · ")}</span></p>}
        </details>
      )}
      {row.model && <p className="mt-2 text-xs text-muted-foreground" dir="ltr" style={{ textAlign: "right" }}>{row.model}</p>}
    </li>
  );
}
