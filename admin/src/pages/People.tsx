import { useDeferredValue, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@admin/kit/badge";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { trpc } from "@admin/lib/trpc";
import { Confirm } from "../ui/Confirm";
import { LoadError, Loading, PageHeader } from "../ui/states";
import { ACCOUNT, PLAN, ROLE, day, word } from "../ui/words";

/** Everyone who signed up, newest first; type a name, phone or email to find one person. */
export function People() {
  const utils = trpc.useUtils();
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query.trim());
  const [role, setRole] = useState<"" | "staff" | "admin" | "moderator">("");
  const [plan, setPlan] = useState<"" | "free" | "pro" | "ultra">("");
  const people = trpc.adminConsole.searchPeople.useInfiniteQuery(
    { query: deferred, limit: 50, ...(role ? { role } : {}), ...(plan ? { plan } : {}) },
    { getNextPageParam: (last) => last.nextCursor },
  );
  const list = people.data?.pages.flatMap((page) => page.people) ?? [];
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportFormat, setExportFormat] = useState<"csv" | "json">("csv");
  const exportAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => exportAbortRef.current?.abort(), []);

  async function startExport() {
    if (exporting) return;
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExporting(true);
    try {
      const res = await fetch(`/api/admin/export/users?format=${exportFormat}`, {
        method: "POST",
        credentials: "include",
        signal: controller.signal,
      });
      if (!res.ok) {
        let message = "ماقدرناش ننزّل القايمة دلوقتي. جرّب تاني.";
        try {
          const body = (await res.json()) as { error?: string | { message?: string } };
          const parsed = typeof body?.error === "string" ? body.error : body?.error?.message;
          if (parsed) message = parsed;
        } catch {
          // Keep the Arabic fallback when the response body is not JSON.
        }
        if (res.status === 401 || res.status === 403) {
          void utils.staffAccess.status.invalidate();
        }
        toast.error(message);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      try {
        const link = Object.assign(document.createElement("a"), {
          href: url,
          download: `users_export.${exportFormat}`,
        });
        document.body.appendChild(link);
        link.click();
        link.remove();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
      setExportOpen(false);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      toast.error("ماقدرناش ننزّل القايمة دلوقتي. جرّب تاني.");
    } finally {
      if (exportAbortRef.current === controller) exportAbortRef.current = null;
      setExporting(false);
    }
  }

  return (
    <div>
      <PageHeader title="الناس" description="دوّر بالاسم أو رقم التليفون أو الإيميل، وافتح أي حد تشوف كل حاجة عنه."
        actions={<Button variant="outline" onClick={() => setExportOpen(true)}>نزّل القايمة كلها</Button>} />
      <Confirm
        open={exportOpen}
        onOpenChange={(open) => {
          if (!open) exportAbortRef.current?.abort();
          setExportOpen(open);
        }}
        title="تنزيل كل المستخدمين"
        confirmLabel="نزّل"
        busy={exporting}
        onConfirm={() => void startExport()}
      >
        <p>ملف فيه اسم كل مستخدم ورقمه وإيميله وباقته وآخر دخول. ده بيانات شخصية: احفظه في مكان آمن وامسحه لما تخلص. التنزيل بيتسجل في سجل الأدمن.</p>
        <div className="mt-3 flex items-center gap-2 text-sm">
          <label htmlFor="people-export-format" className="text-muted-foreground">الصيغة</label>
          <select
            id="people-export-format"
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={exportFormat}
            disabled={exporting}
            onChange={(e) => setExportFormat(e.target.value as "csv" | "json")}
          >
            <option value="csv">CSV</option>
            <option value="json">JSON</option>
          </select>
        </div>
      </Confirm>
      <div className="mb-4 flex flex-wrap items-center gap-2">
      <div className="relative w-full max-w-md">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="منى، 0101234، mona@…"
          className="ps-9"
          aria-label="دوّر على شخص"
        />
      </div>
        <select aria-label="الصلاحية" className="h-9 rounded-md border bg-background px-2 text-sm" value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
          <option value="">كل الصلاحيات</option>
          <option value="staff">كل الفريق</option>
          <option value="admin">{ROLE.admin}</option>
          <option value="moderator">{ROLE.moderator}</option>
        </select>
        <select aria-label="الباقة" className="h-9 rounded-md border bg-background px-2 text-sm" value={plan} onChange={(e) => setPlan(e.target.value as typeof plan)}>
          <option value="">كل الباقات</option>
          {Object.entries(PLAN).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>

      {people.isLoading ? (
        <Loading />
      ) : !people.data ? (
        <LoadError message="ماقدرناش نجيب القايمة." onRetry={() => people.refetch()} />
      ) : list.length === 0 ? (
        <p className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
          {deferred ? `مفيش حد بالاسم أو الرقم «${deferred}».` : role || plan ? "مفيش حد بالاختيار ده." : "لسه مفيش حد سجّل."}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-background">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-muted/50 text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 text-start font-medium">الاسم</th>
                <th className="px-4 py-2.5 text-start font-medium">التواصل</th>
                <th className="px-4 py-2.5 text-start font-medium">الباقة</th>
                <th className="px-4 py-2.5 text-start font-medium">سجّل من</th>
                <th className="px-4 py-2.5 text-start font-medium">آخر دخول</th>
              </tr>
            </thead>
            <tbody>
              {list.map((person) => (
                <tr key={`${person.type}-${person.id}`} className="border-t hover:bg-muted/40">
                  <td className="px-4 py-2.5">
                    <Link to={`/people/${person.type}/${person.id}`} className="font-semibold text-emerald-800 hover:underline dark:text-emerald-300">
                      {person.name || "من غير اسم"}
                    </Link>
                    {person.role !== "user" && (
                      <Badge variant="outline" className="ms-2">
                        {word(ROLE, person.role)}
                      </Badge>
                    )}
                    <div className="text-xs text-muted-foreground">{word(ACCOUNT, person.type)}</div>
                  </td>
                  <td className="px-4 py-2.5" dir="ltr" style={{ textAlign: "right" }}>
                    {person.contact ?? "—"}
                  </td>
                  <td className="px-4 py-2.5">{word(PLAN, person.plan)}</td>
                  <td className="px-4 py-2.5">{day(person.createdAt)}</td>
                  <td className="px-4 py-2.5">{day(person.lastSignInAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {people.hasNextPage && (
        <Button className="mt-3" variant="outline" disabled={people.isFetchingNextPage} onClick={() => void people.fetchNextPage()}>هات كمان</Button>
      )}
    </div>
  );
}
