import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Bell } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@admin/kit/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@admin/kit/sheet";
import { trpc } from "@admin/lib/trpc";

/** Where an alert's own words send the admin, so its page is one click away. */
export function alertPage(body: string): { to: string; label: string } | null {
  if (body.includes("مكالم")) return { to: "/plans?tab=voice&view=projects", label: "افتح مشاريع جوجل" };
  if (body.includes("«حالة السيرفر»")) return { to: "/status", label: "افتح حالة السيرفر" };
  if (body.includes("«التشغيل»")) return { to: "/operations", label: "افتح التشغيل" };
  return null;
}

const at = (value: string | Date) => new Date(value).toLocaleString("ar-EG-u-nu-latn", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Cairo" });

/**
 * The admin's alerts on every page: a bell with how many are new, the list behind it, and a pop-up for one that arrives
 * while the console is open. Opening the list does not mark them read; the button does.
 */
export function AlertsBell() {
  const [open, setOpen] = useState(false);
  const utils = trpc.useUtils();
  const alerts = trpc.adminConsole.alerts.useQuery(undefined, { refetchInterval: 20_000 });
  const read = trpc.adminConsole.markAlertsRead.useMutation({ onSuccess: () => void utils.adminConsole.alerts.invalidate() });
  const rows = alerts.data;
  const newest = useRef<number | null>(null);
  useEffect(() => {
    if (!rows) return;
    const seen = newest.current;
    newest.current = Math.max(seen ?? 0, ...rows.map((row) => row.id));
    // What was there when the console opened is behind the bell; only what arrives after it pops up.
    if (seen === null) return;
    const arrived = rows.filter((row) => row.id > seen && !row.isRead);
    if (arrived.length > 3) toast.error(`${arrived.length} تنبيهات جديدة`, { description: "افتح الجرس فوق وشوفهم.", duration: 12_000 });
    else for (const row of arrived) toast.error(row.title, { description: row.body, duration: 12_000 });
  }, [rows]);
  const unread = (rows ?? []).filter((row) => !row.isRead).length;

  return (
    <>
      <Button variant="ghost" size="icon" className="relative" aria-label={unread ? `التنبيهات: ${unread} جديد` : "التنبيهات"} onClick={() => setOpen(true)}>
        <Bell className="size-5" aria-hidden />
        {unread > 0 && (
          <span className="num absolute -top-0.5 -end-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-bold text-white" aria-hidden>
            {unread >= 20 ? "20+" : unread}
          </span>
        )}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" className="flex w-full flex-col gap-0 sm:max-w-md">
          <SheetHeader>
            <SheetTitle>التنبيهات</SheetTitle>
            <SheetDescription>آخر 20 تنبيه من السيرفر. العطل اللي بيتكرر بيتبعت مرة كل ساعة.</SheetDescription>
            {unread > 0 && (
              <Button size="sm" variant="outline" className="self-start" disabled={read.isPending} onClick={() => read.mutate()}>
                اتقرت كلها
              </Button>
            )}
          </SheetHeader>
          <ul className="flex-1 divide-y overflow-y-auto px-4 text-sm">
            {rows?.length === 0 && <li className="py-6 text-center text-muted-foreground">مفيش تنبيهات.</li>}
            {alerts.isError && <li className="py-6 text-center text-red-700 dark:text-red-400">ماقدرناش نجيب التنبيهات.</li>}
            {(rows ?? []).map((row) => {
              const page = alertPage(`${row.title} ${row.body}`);
              return (
                <li key={row.id} className={`space-y-1 py-3 ${row.isRead ? "text-muted-foreground" : ""}`}>
                  <div className="font-bold">{row.title}</div>
                  <div className="text-xs text-muted-foreground">{at(row.createdAt)}</div>
                  <p>{row.body}</p>
                  {page && (
                    <Link to={page.to} className="font-semibold underline" onClick={() => setOpen(false)}>
                      {page.label}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </SheetContent>
      </Sheet>
    </>
  );
}
