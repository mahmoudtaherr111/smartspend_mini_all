import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { trpc } from "@admin/lib/trpc";
import { Confirm } from "../../ui/Confirm";
import { LoadError, Loading } from "../../ui/states";

const KIND: Record<string, string> = {
  card_purchase: "شراء بالكارت", international_purchase: "شراء بعملة تانية", online_purchase: "شراء أونلاين", bill_payment: "فاتورة",
  mobile_recharge: "شحن رصيد", transfer_out: "تحويل خارج", transfer_in: "تحويل داخل", atm_withdrawal: "سحب نقدي", cash_deposit: "إيداع",
  refund: "مرتجع", reversal: "إلغاء", salary: "مرتب", fee: "رسوم", interest: "فوايد", cashback: "كاش باك", card_payment: "سداد كارت",
  installment: "قسط", other: "تاني",
};
const OUTCOME: Record<string, string> = {
  recorded: "اتسجلت", review: "مستنية المستخدم", merged: "اتضمت لعملية تانية", not_transaction: "مش عملية فلوس", declined: "مرفوضة",
  on_hold: "محجوزة", failed: "الموديل مابيردش", invalid_reply: "رد غلط", financial_upgrade: "مستنية الدفتر", disabled: "مقفول",
  capacity: "زحمة", daily_cap: "سقف التكلفة", daily_share: "حد الشخص في اليوم", monthly_budget: "رصيد الشخص في الشهر", consent: "مستنية موافقته على النص الجديد", expired_failed: "عدّى وقتها", gone: "اتمسحت", held: "فوق حد الباقة",
};

/** What capture did per bank and kind of message, the model's queue, and taking back one bank's recordings. */
export function Numbers() {
  const [days, setDays] = useState(7);
  const funnel = trpc.captureAdmin.funnel.useQuery({ days });
  const catalog = trpc.captureAdmin.catalog.useQuery();
  const [undo, setUndo] = useState({ sourceSlug: "", hours: "24" });
  const [preview, setPreview] = useState<{ rows: number; users: number; corrected: number; max: number; range: { sourceSlug: string; from: string; to: string; onlyAuto: boolean } } | null>(null);
  const [undoProgress, setUndoProgress] = useState<{ removed: number; total: number } | null>(null);
  const bulk = trpc.captureAdmin.bulkUndo.useMutation({ onError: (error) => toast.error(error.message) });

  const resume = trpc.captureAdmin.resumeSource.useMutation({
    onSuccess: () => { toast.success("رجع يسجّل لوحده"); void funnel.refetch(); },
    onError: (error) => toast.error(error.message),
  });
  const again = trpc.captureAdmin.readAgain.useMutation({
    onSuccess: ({ queued, more }) => {
      toast.success(queued ? `${queued} رسالة رجعت للقراية${more ? "، ولسه فيه غيرها" : ""}` : "مفيش رسايل اتسابت من غير قراية");
      void funnel.refetch();
    },
    onError: (error) => toast.error(error.message),
  });

  if (funnel.isLoading) return <Loading />;
  if (!funnel.data) return <LoadError message="ماقدرناش نجيب الأرقام." onRetry={() => funnel.refetch()} />;
  const data = funnel.data;
  const waiting = data.model.filter((row) => row.status !== "done").reduce((sum, row) => sum + row.jobs, 0);

  const runUndo = async () => {
    const range = { sourceSlug: undo.sourceSlug.trim().toLowerCase(), from: new Date(Date.now() - Number(undo.hours) * 3600_000).toISOString(), to: new Date().toISOString(), onlyAuto: true };
    const counted = await bulk.mutateAsync({ ...range, apply: false });
    if (!counted.rows) {
      if (counted.corrected > 0) {
        return void toast.info(`مفيش عمليات هتتلغي — فيه ${counted.corrected} عملية أصحابها عدّلوها بإيدهم وبتفضل زي ما هي.`);
      }
      return void toast.info("مفيش عمليات اتسجلت لوحدها من البنك ده في الفترة دي.");
    }
    setPreview({ rows: counted.rows, users: counted.users, corrected: counted.corrected, max: counted.max, range });
  };
  const applyUndo = async () => {
    if (!preview) return;
    let totalRemoved = 0;
    let remaining = preview.rows;
    setUndoProgress({ removed: 0, total: preview.rows });
    try {
      for (;;) {
        const done = await bulk.mutateAsync({ ...preview.range, apply: true });
        totalRemoved += done.removed;
        remaining = done.remaining;
        setUndoProgress({ removed: totalRemoved, total: preview.rows });
        if (remaining <= 0 || done.removed === 0) break;
      }
      setPreview(null);
      toast.success(
        remaining > 0
          ? `اتلغت ${totalRemoved} عملية، ولسه فاضل ${remaining} — دوس تاني عشان تكمل.`
          : `اتلغت ${totalRemoved} عملية بالكامل، واتبعت تنبيه لكل مستخدم.`,
      );
      void funnel.refetch();
    } catch {
      if (totalRemoved > 0) {
        setPreview({ ...preview, rows: remaining });
        toast.info(`اتلغت ${totalRemoved} عملية قبل ما يحصل خطأ، ولسه فاضل ${remaining} — دوس تاني عشان تكمل.`);
        void funnel.refetch();
      }
    } finally {
      setUndoProgress(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {[1, 7, 30].map((value) => (
          <Button key={value} size="sm" variant={days === value ? "default" : "outline"} onClick={() => setDays(value)}>
            {value === 1 ? "النهارده" : `آخر ${value} يوم`}
          </Button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="اتسجلت لوحدها" value={data.rows.reduce((sum, row) => sum + row.auto, 0)} />
        <Stat label="اتلغت أو اتعدّلت" value={data.rows.reduce((sum, row) => sum + row.autoUndone, 0)} tone="warn" />
        <Stat label="مستنية الموديل دلوقتي" value={waiting} hint={data.oldestWaitingAt ? `أقدم واحدة من ${new Date(data.oldestWaitingAt).toLocaleTimeString("ar-EG")}` : undefined} />
      </div>
      {data.paused.length > 0 && (
        <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          <p>بنوك موقفة عن التسجيل لوحدها، ورسايلها بتستنى المستخدم:</p>
          {data.paused.map((slug) => (
            <div key={slug} className="flex items-center justify-between gap-3">
              <span dir="ltr">{slug}</span>
              <Button size="sm" variant="outline" disabled={resume.isPending} onClick={() => resume.mutate({ sourceSlug: slug })}>رجّعه يسجّل لوحده</Button>
            </div>
          ))}
        </div>
      )}

      <section className="overflow-x-auto rounded-xl border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>{["البنك", "النوع", "اتسجلت", "لوحدها", "اتلغت/اتعدّلت", "مستنية", "فوق الحد"].map((head) => <th key={head} className="p-2 text-start font-medium">{head}</th>)}</tr>
          </thead>
          <tbody>
            {data.rows.length === 0 ? (
              <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">مفيش رسايل في الفترة دي.</td></tr>
            ) : data.rows.map((row) => {
              const undoneShare = row.auto ? row.autoUndone / row.auto : 0;
              return (
                <tr key={`${row.sourceSlug}:${row.kind}`} className="border-t">
                  <td className="p-2" dir="ltr">{row.sourceSlug ?? "غير معروف"}</td>
                  <td className="p-2">{KIND[row.kind] ?? row.kind}</td>
                  <td className="num p-2">{row.recorded}</td>
                  <td className="num p-2">{row.auto}</td>
                  <td className={`num p-2 ${undoneShare >= 0.1 ? "font-bold text-rose-700" : ""}`}>
                    {row.autoUndone}
                    {row.autoCorrected > 0 && <span className="ms-1 text-xs font-normal text-muted-foreground">({row.autoCorrected} اتعدّلت)</span>}
                  </td>
                  <td className="num p-2">{row.review}</td>
                  <td className="num p-2">{row.held}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="rounded-xl border p-4">
        <h3 className="font-semibold">رسايل اترمت على إنها كود سري</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">مابيتحفظش منها حاجة. لو بنك عدده عالي فجأة، يبقى رسايل الدفع بتاعته شكلها زي الكود: جرّب رسالة منه في «جرّب رسالة».</p>
        <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
          {data.drops.length === 0 ? <li className="text-muted-foreground">مفيش.</li> : data.drops.map((row) => (
            <li key={`${row.sourceSlug}:${row.reason}`} className="flex justify-between border-b py-1">
              <span dir={row.sourceSlug ? "ltr" : undefined}>{row.sourceSlug ?? "مرسل غير معروف"}</span>
              <span className="num font-semibold">{row.drops}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-xl border p-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-semibold">طابور الذكاء الاصطناعي</h3>
          <Button size="sm" variant="outline" disabled={again.isPending} onClick={() => again.mutate()}>اقرا اللي مااتقراش تاني</Button>
        </div>
        <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
          {data.model.length === 0 ? <li className="text-muted-foreground">مفيش.</li> : data.model.map((row) => (
            <li key={`${row.status}:${row.outcome}`} className="flex justify-between border-b py-1">
              <span>{row.status === "done" ? OUTCOME[row.outcome ?? ""] ?? row.outcome : `${row.status === "running" ? "بتتقري" : "مستنية"}${row.outcome ? ` (${OUTCOME[row.outcome] ?? row.outcome})` : ""}`}</span>
              <span className="num font-semibold">{row.jobs}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-xl border border-rose-200 p-4">
        <h3 className="font-semibold">إلغاء جماعي لبنك</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">لو بنك غيّر شكل رسايله واتسجلت عمليات غلط، الغي اللي اتسجل لوحده منه في آخر كام ساعة. هتشوف العدد قبل ما تأكد.</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Input className="w-40" dir="ltr" list="bulk-undo-sources" placeholder="cib" aria-label="البنك" value={undo.sourceSlug} onChange={(e) => setUndo({ ...undo, sourceSlug: e.target.value })} />
          <datalist id="bulk-undo-sources">
            {(catalog.data?.sources ?? []).filter((s) => s.kind !== "sms_app").map((s) => <option key={s.slug} value={s.slug}>{s.nameAr}</option>)}
          </datalist>
          <Input className="w-24" dir="ltr" inputMode="numeric" aria-label="الساعات" value={undo.hours} onChange={(e) => setUndo({ ...undo, hours: e.target.value.replace(/\D/g, "") })} />
          <span className="text-sm text-muted-foreground">ساعة</span>
          <Button variant="destructive" size="sm" disabled={!undo.sourceSlug.trim() || !Number(undo.hours) || bulk.isPending} onClick={() => void runUndo()}>شوف العدد وألغي</Button>
        </div>
      </section>
      <Confirm open={!!preview} onOpenChange={(open) => !open && !undoProgress && setPreview(null)} title={`تلغي ${preview?.rows ?? 0} عملية؟`} confirmLabel="ألغيها" danger
        typeToConfirm={preview?.range.sourceSlug} busy={bulk.isPending || !!undoProgress} onConfirm={() => void applyUndo()}>
        <div className="space-y-2">
          <p>هتتمسح من دفاتر {preview?.users ?? 0} مستخدم، وكل واحد هيرجعله عدد عملياته في الشهر وهيوصله تنبيه في التطبيق بالعدد والتواريخ. ده مابيترجعش.</p>
          {preview && preview.corrected > 0 && (
            <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">
              فيه {preview.corrected} عملية أصحابها عدّلوها بإيدهم — دي هتفضل في دفاترهم ومش هتتمسح.
            </p>
          )}
          {preview && preview.rows > preview.max && (
            <p className="text-xs text-muted-foreground">
              العدد أكبر من {preview.max}، فهيتلغي على دفعات لحد ما يخلص كله.
            </p>
          )}
          {undoProgress && (
            <p className="text-xs font-semibold">جاري الإلغاء… اتلغت {undoProgress.removed} من {undoProgress.total}</p>
          )}
        </div>
      </Confirm>
    </div>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: number; hint?: string; tone?: "warn" }) {
  return (
    <div className="rounded-xl border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`num text-2xl font-bold ${tone === "warn" && value > 0 ? "text-amber-700" : ""}`}>{value.toLocaleString("ar-EG")}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}
