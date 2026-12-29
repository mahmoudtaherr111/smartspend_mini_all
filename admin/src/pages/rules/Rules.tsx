import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { CATEGORIES } from "@contracts/categories";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { trpc } from "@admin/lib/trpc";
import { Confirm } from "../../ui/Confirm";
import { LoadError, Loading, PageHeader } from "../../ui/states";
import { dayTime } from "../../ui/words";

const categoryName = (categoryId: string, subId?: string | null) => {
  const category = CATEGORIES.find((item) => item.id === categoryId || item.name_ar === categoryId);
  const sub = category?.subcategories.find((item) => item.id === subId || item.name_ar === subId);
  return [category?.name_ar ?? categoryId, sub?.name_ar ?? subId].filter(Boolean).join(" / ");
};

/**
 * What the app learned from people: what their corrections left and the words they taught it. Of everyone, or of one
 * person on their page. Removing one makes the app read such a sentence afresh.
 */
export function Learned({ person }: { person?: { type: "oauth" | "local"; id: number } }) {
  const utils = trpc.useUtils();
  const [search, setSearch] = useState("");
  const [removing, setRemoving] = useState<{ kind: "rule" | "word"; id: number; text: string } | null>(null);
  const learned = trpc.admin.getLearnedRules.useInfiniteQuery(
    { person, limit: 50 },
    { getNextPageParam: (last) => last.nextCursor },
  );
  const remove = trpc.admin.deleteLearnedRule.useMutation({
    onSuccess: () => { toast.success("اتشالت"); setRemoving(null); void utils.admin.getLearnedRules.invalidate(); },
    onError: (error) => toast.error(error.message),
  });
  const rows = useMemo(() => {
    const q = search.trim();
    return (learned.data?.pages.flatMap((page) => page.rules) ?? [])
      .filter((row) => !q || row.text.includes(q) || row.userName.includes(q) || categoryName(row.category, row.subCategory).includes(q));
  }, [learned.data, search]);
  if (learned.isLoading) return <Loading />;
  if (!learned.data) return <LoadError message="ماقدرناش نجيب اللي التطبيق اتعلمه." onRetry={() => learned.refetch()} />;

  return (
    <div className="space-y-3">
      {!person && <Input className="max-w-xs" placeholder="دوّر في اللي ظاهر" value={search} onChange={(e) => setSearch(e.target.value)} />}
      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
          {person ? "التطبيق لسه ما اتعلمش منه حاجة." : "مفيش حاجة هنا."}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-sm">
            <thead><tr className="border-b bg-muted/40"><th className="p-3 text-start">لما يكتب</th><th className="p-3 text-start">بتتسجل</th>{!person && <th className="p-3 text-start">مين</th>}<th className="p-3 text-start">إمتى</th><th className="p-3" /></tr></thead>
            <tbody className="divide-y">
              {rows.map((row) => (
                <tr key={`${row.kind}-${row.id}`}>
                  <td className="p-3">
                    <span className="font-semibold">{row.text}</span>
                    <div className="text-xs text-muted-foreground">{row.kind === "rule" ? "من تصحيحه" : "كلمة علّمها للتطبيق"}</div>
                  </td>
                  <td className="p-3">{categoryName(row.category, row.subCategory)}</td>
                  {!person && <td className="p-3"><Link className="underline" to={`/people/${row.userType}/${row.userId}`}>{row.userName}</Link></td>}
                  <td className="p-3 text-muted-foreground">{dayTime(row.createdAt)}</td>
                  <td className="p-3 text-end"><Button size="sm" variant="ghost" className="text-red-700" onClick={() => setRemoving({ kind: row.kind, id: row.id, text: row.text })}>شيل</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {learned.hasNextPage && (
        <Button size="sm" variant="outline" disabled={learned.isFetchingNextPage} onClick={() => void learned.fetchNextPage()}>هات كمان</Button>
      )}
      <Confirm open={!!removing} onOpenChange={(open) => !open && setRemoving(null)} title="شيل اللي اتعلمه" confirmLabel="شيل" danger busy={remove.isPending}
        onConfirm={() => removing && remove.mutate({ kind: removing.kind, id: removing.id })}>
        <p>«{removing?.text}» هتتشال من عند الشخص ده بس. المرة الجاية، التطبيق هيصنّف الجملة من الأول أو يسأله.</p>
      </Confirm>
    </div>
  );
}

const STATUS: Record<string, string> = { pending: "مستني", resolved: "اتحل", ignored: "اتساب" };

/** Questions the app asked someone about a sentence it could not finish (who, or which category). */
function Questions() {
  const utils = trpc.useUtils();
  const [showAll, setShowAll] = useState(false);
  const list = trpc.admin.getPendingClarifications.useInfiniteQuery(
    { status: showAll ? "all" : "pending", limit: 50 },
    { getNextPageParam: (last) => last.nextCursor },
  );
  const resolve = trpc.admin.resolveClarification.useMutation({
    onSuccess: () => void utils.admin.getPendingClarifications.invalidate(),
    onError: (error) => toast.error(error.message),
  });
  if (list.isLoading) return <Loading />;
  if (!list.data) return <LoadError message="ماقدرناش نجيب الأسئلة." onRetry={() => list.refetch()} />;
  const counts = list.data.pages[0]?.counts ?? { pending: 0, total: 0 };
  const rows = list.data.pages.flatMap((page) => page.items);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={showAll ? "outline" : "default"} onClick={() => setShowAll(false)}>المستنية ({counts.pending})</Button>
        <Button size="sm" variant={showAll ? "default" : "outline"} onClick={() => setShowAll(true)}>الكل ({counts.total})</Button>
        <span className="text-sm text-muted-foreground">المستخدم بيجاوب من التطبيق. من هنا تقفل سؤال قديم محدش هيجاوبه، والأسئلة المستنية أكتر من 30 يوم بتتشال لوحدها.</span>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">مفيش أسئلة مستنية.</p>
      ) : (
        <ul className="divide-y rounded-xl border">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-start gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{row.question}</div>
                <div className="text-sm text-muted-foreground">الجملة: «{row.originalText}»</div>
                <div className="text-xs text-muted-foreground">
                  <Link className="underline" to={`/people/${row.userType}/${row.userId}`}>صاحبها</Link> · {dayTime(row.createdAt)} · {STATUS[row.status] ?? row.status}
                </div>
              </div>
              {row.status === "pending" && (
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: row.id, status: "resolved" })}>اتحل</Button>
                  <Button size="sm" variant="ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: row.id, status: "ignored" })}>سيبه</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <Button size="sm" variant="outline" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>هات كمان</Button>
      )}
    </div>
  );
}

const TABS = [
  { id: "learned", label: "اللي التطبيق اتعلمه" },
  { id: "questions", label: "أسئلة للمستخدمين" },
] as const;

export function Rules() {
  const [open, setOpen] = useState<(typeof TABS)[number]["id"]>("learned");
  return (
    <div>
      <PageHeader title="القاموس والأسئلة" description="اللي التطبيق اتعلمه من تصحيحات الناس وكلماتهم، والأسئلة اللي التطبيق سألها لما ماقدرش يكمّل جملة." />
      <div className="mb-4 flex flex-wrap gap-2" role="tablist">
        {TABS.map((tab) => (
          <Button key={tab.id} size="sm" role="tab" aria-selected={open === tab.id} variant={open === tab.id ? "default" : "outline"} onClick={() => setOpen(tab.id)}>{tab.label}</Button>
        ))}
      </div>
      {open === "learned" ? <Learned /> : <Questions />}
    </div>
  );
}
