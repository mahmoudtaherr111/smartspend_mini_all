import { useMemo, useState } from "react";
import {
  CERTIFICATE_PAYOUTS,
  CERTIFICATE_PAYOUT_LABELS,
  MARKET_BANKS,
  MARKET_DEFAULT_TTL_MINUTES,
  MARKET_KIND_LABELS,
  MARKET_SWITCHES,
  parseCertificatesTable,
  parseMarketBounds,
  serializeCertificatesTable,
  type CertificatePayout,
  type CertificateRow,
  type MarketSwitch,
} from "@contracts/market";
import { GEMINI_TEXT_MODELS } from "@contracts/voice-models";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { Switch } from "@admin/kit/switch";
import { Textarea } from "@admin/kit/textarea";
import type { Props } from "./PlanMatrix";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1 text-sm">
      <span className="font-semibold">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

function Num({ value, onChange, decimal }: { value: string; onChange: (value: string) => void; decimal?: boolean }) {
  return <Input dir="ltr" inputMode="decimal" className="w-28" value={value} onChange={(e) => onChange(e.target.value.replace(decimal ? /[^\d.]/g : /[^\d]/g, ""))} />;
}

/** Today's date on Cairo's clock, `YYYY-MM-DD`. */
function cairoToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
}

interface Draft {
  bank: string;
  product: string;
  kind: "certificate" | "deposit";
  termMonths: string;
  ratePct: string;
  payout: CertificatePayout;
  minAmount: string;
  sourceUrl: string;
}

const toDraft = (row: CertificateRow): Draft => ({
  bank: row.bank,
  product: row.product,
  kind: row.kind,
  termMonths: String(row.termMonths),
  ratePct: String(row.ratePct),
  payout: row.payout,
  minAmount: row.minAmount ? String(row.minAmount) : "",
  sourceUrl: row.sourceUrl ?? "",
});

/** A draft row the server will accept: the same rules `parseCertificatesTable` applies when it reads the setting. */
function toRow(draft: Draft, bounds: { min: number; max: number }): CertificateRow | null {
  const termMonths = Number(draft.termMonths);
  const ratePct = Number(draft.ratePct);
  if (!draft.product.trim() || !Number.isInteger(termMonths) || termMonths < 1 || termMonths > 600) return null;
  if (!draft.ratePct || !Number.isFinite(ratePct) || ratePct < bounds.min || ratePct > bounds.max) return null;
  const minAmount = Number(draft.minAmount);
  return {
    bank: draft.bank,
    product: draft.product.trim(),
    kind: draft.kind,
    termMonths,
    ratePct,
    payout: draft.payout,
    ...(minAmount > 0 ? { minAmount } : {}),
    ...(draft.sourceUrl.trim() ? { sourceUrl: draft.sourceUrl.trim() } : {}),
  };
}

const EMPTY_DRAFT: Draft = { bank: "nbe", product: "", kind: "certificate", termMonths: "36", ratePct: "", payout: "monthly", minAmount: "", sourceUrl: "" };

/** The certificates and deposits the voice assistant reads from while they are recent: one row per product. */
function CertificatesEditor({ formData, updateField }: Props) {
  const bounds = useMemo(() => parseMarketBounds(formData.market_bounds).certificate_rate_pct, [formData.market_bounds]);
  const saved = useMemo(() => parseCertificatesTable(formData.market_certificates_table, bounds), [formData.market_certificates_table, bounds]);
  const [drafts, setDrafts] = useState<Draft[]>(() => saved.rows.map(toDraft));
  const updatedAt = saved.updatedAt;
  const freshDays = Number(formData.market_certificates_fresh_days) || 7;
  const ageDays = updatedAt ? Math.floor((Date.parse(`${cairoToday()}T00:00:00Z`) - Date.parse(`${updatedAt}T00:00:00Z`)) / 86_400_000) : null;
  const old = ageDays === null || ageDays > freshDays;

  const write = (next: Draft[], date = updatedAt) => {
    setDrafts(next);
    const rows = next.map((draft) => toRow(draft, bounds)).filter((row): row is CertificateRow => row !== null);
    updateField("market_certificates_table", serializeCertificatesTable({ updatedAt: date, rows }));
  };
  const change = (index: number, patch: Partial<Draft>) => write(drafts.map((draft, at) => (at === index ? { ...draft, ...patch } : draft)));
  const invalid = drafts.filter((draft) => toRow(draft, bounds) === null).length;

  return (
    <section className="space-y-3 rounded-xl border p-4">
      <div>
        <h2 className="font-bold">جدول الشهادات والودائع</h2>
        <p className="text-sm text-muted-foreground">
          المساعد بيقرا منه الأول طول ما تاريخه جديد (في خلال {freshDays} أيام)، من غير بحث ومن غير تكلفة. بعدها بيدوّر على النت، ولو البحث مقفول بيقول الأرقام القديمة بتاريخها.
          العائد بالنسبة في السنة، وبين {bounds.min} و{bounds.max}.
        </p>
      </div>
      <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg p-3 text-sm ${old ? "bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200" : "bg-muted/40"}`}>
        <span>{updatedAt ? `آخر مراجعة: ${updatedAt}${old ? " (قديمة، المساعد مش هيعتمد عليها)" : ""}` : "الجدول لسه ماتراجعش، المساعد مش هيعتمد عليه."}</span>
        <Button size="sm" variant="outline" onClick={() => write(drafts, cairoToday())} disabled={!saved.rows.length && !drafts.length}>راجعت الأرقام مع البنوك النهارده</Button>
      </div>
      {invalid > 0 && <p className="text-sm text-red-600">{invalid} صف ناقص أو خارج الحدود، ومش هيتحفظ لحد ما تكمّله.</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/40">
              {["البنك", "الاسم", "النوع", "المدة (شهور)", "العائد %", "الصرف", "أقل مبلغ", "صفحة المنتج", ""].map((title) => <th key={title} className="p-2 text-start font-semibold">{title}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y">
            {drafts.map((draft, index) => (
              <tr key={index} className={toRow(draft, bounds) ? "" : "bg-red-50/60 dark:bg-red-950/20"}>
                <td className="p-2">
                  <select aria-label="البنك" className="h-9 rounded-md border bg-background px-2" value={draft.bank} onChange={(e) => change(index, { bank: e.target.value })}>
                    {MARKET_BANKS.map((bank) => <option key={bank.id} value={bank.id}>{bank.ar}</option>)}
                  </select>
                </td>
                <td className="p-2"><Input aria-label="الاسم" className="min-w-40" value={draft.product} onChange={(e) => change(index, { product: e.target.value })} /></td>
                <td className="p-2">
                  <select aria-label="النوع" className="h-9 rounded-md border bg-background px-2" value={draft.kind} onChange={(e) => change(index, { kind: e.target.value as Draft["kind"] })}>
                    <option value="certificate">شهادة</option>
                    <option value="deposit">وديعة</option>
                  </select>
                </td>
                <td className="p-2"><Num value={draft.termMonths} onChange={(value) => change(index, { termMonths: value })} /></td>
                <td className="p-2"><Num decimal value={draft.ratePct} onChange={(value) => change(index, { ratePct: value })} /></td>
                <td className="p-2">
                  <select aria-label="الصرف" className="h-9 rounded-md border bg-background px-2" value={draft.payout} onChange={(e) => change(index, { payout: e.target.value as CertificatePayout })}>
                    {CERTIFICATE_PAYOUTS.map((payout) => <option key={payout} value={payout}>{CERTIFICATE_PAYOUT_LABELS[payout]}</option>)}
                  </select>
                </td>
                <td className="p-2"><Num value={draft.minAmount} onChange={(value) => change(index, { minAmount: value })} /></td>
                <td className="p-2"><Input aria-label="صفحة المنتج" dir="ltr" className="min-w-44" placeholder="https://" value={draft.sourceUrl} onChange={(e) => change(index, { sourceUrl: e.target.value })} /></td>
                <td className="p-2"><Button size="sm" variant="ghost" onClick={() => write(drafts.filter((_, at) => at !== index))}>حذف</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Button size="sm" variant="outline" onClick={() => setDrafts([...drafts, { ...EMPTY_DRAFT }])}>إضافة صف</Button>
    </section>
  );
}

/** The market data the voice assistant answers prices from: what is on, how long it is kept, limits, sources, certificates. */
export function MarketData(props: Props) {
  const { formData, updateField } = props;
  const value = (key: string) => formData[key] ?? "";
  const on = (key: string) => formData[key] !== "false";
  return (
    <div className="space-y-4">
      <section className="rounded-xl border">
        <div className="border-b p-4">
          <h2 className="font-bold">أنواع المعلومات</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            كل رقم بيتقال معاه مصدره ووقته، ومن غير مصدر مبيتقالش. الخدمة معلومات وحسابات بس، من غير ترشيح ولا توقع (قرار الرقابة المالية 57 لسنة 2024).
          </p>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/40"><th className="p-3 text-start font-semibold">النوع</th><th className="p-3 text-start font-semibold">شغال</th><th className="p-3 text-start font-semibold">بيفضل محفوظ لكل الناس (دقيقة)</th></tr>
          </thead>
          <tbody className="divide-y">
            {MARKET_SWITCHES.map((name: MarketSwitch) => (
              <tr key={name}>
                <td className="p-3">{MARKET_KIND_LABELS[name]}</td>
                <td className="p-3"><Switch aria-label={MARKET_KIND_LABELS[name]} checked={on(`market_enabled_${name}`)} onCheckedChange={(checked) => updateField(`market_enabled_${name}`, String(checked))} /></td>
                <td className="p-3"><Num value={value(`market_ttl_${name}_minutes`)} onChange={(v) => updateField(`market_ttl_${name}_minutes`, v)} /><span className="ms-2 text-xs text-muted-foreground">الأساسي {MARKET_DEFAULT_TTL_MINUTES[name]}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="grid gap-4 rounded-xl border p-4 md:grid-cols-3">
        <h2 className="font-bold md:col-span-3">الحدود (كل بحث بيكلّف)</h2>
        <Field label="بحث للمستخدم في اليوم" hint="الرد اللي من الكاش ببلاش ومبيتحسبش."><Num value={value("market_user_daily_lookups")} onChange={(v) => updateField("market_user_daily_lookups", v)} /></Field>
        <Field label="بحث في المكالمة الواحدة"><Num value={value("market_call_lookups")} onChange={(v) => updateField("market_call_lookups", v)} /></Field>
        <Field label="بحث لكل الناس في اليوم" hint="0 = من غير حد. بيحمي الحصة المجانية."><Num value={value("market_global_daily_lookups")} onChange={(v) => updateField("market_global_daily_lookups", v)} /></Field>
        <Field label="أسئلة البحث الحر للمستخدم في اليوم"><Num value={value("market_search_user_daily")} onChange={(v) => updateField("market_search_user_daily", v)} /></Field>
        <Field label="أسئلة البحث الحر في المكالمة"><Num value={value("market_search_call")} onChange={(v) => updateField("market_search_call", v)} /></Field>
        <Field label="تكلفة كل بحث جوجل ($)" hint="بتتضاف على التوكنز في تكلفة المكالمة."><Num decimal value={value("market_search_fee_usd")} onChange={(v) => updateField("market_search_fee_usd", v)} /></Field>
      </section>

      <section className="grid gap-4 rounded-xl border p-4 md:grid-cols-2">
        <h2 className="font-bold md:col-span-2">الموديل والتحقق</h2>
        <Field label="موديل البحث" hint="لازم Gemini بيدعم بحث جوجل. لو وقف أو خلصت حصته بيجرب اللي بعده.">
          <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={value("market_model")} onChange={(e) => updateField("market_model", e.target.value)}>
            {GEMINI_TEXT_MODELS.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
          </select>
        </Field>
        <Field label="أقصى فرق للدهب عن السعر العالمي (%)" hint="أبعد من كده الرقم بيتعتبر غلط."><Num decimal value={value("market_gold_parity_tolerance_pct")} onChange={(v) => updateField("market_gold_parity_tolerance_pct", v)} /></Field>
        <Field label="أقصى فرق للعملة عن السعر المرجعي (%)"><Num decimal value={value("market_fx_tolerance_pct")} onChange={(v) => updateField("market_fx_tolerance_pct", v)} /></Field>
        <div className="space-y-3 text-sm">
          {([
            ["market_require_evidence", "الرقم لازم يظهر في السطر اللي الموديل نقله من الصفحة"],
            ["market_gold_parity_fallback", "لو البحث مقفول: الدهب بالسعر العالمي المحسوب (بيتقال إنه محسوب)"],
            ["market_fx_reference_fallback", "لو البحث مقفول: العملة بالسعر المرجعي العالمي (بيتقال إنه مرجعي)"],
          ] as const).map(([key, label]) => (
            <label key={key} className="flex items-center justify-between gap-3">
              <span>{label}</span>
              <Switch aria-label={label} checked={on(key)} onCheckedChange={(checked) => updateField(key, String(checked))} />
            </label>
          ))}
        </div>
        <Field label="حدود معقولية الأرقام (JSON)" hint='مثال: {"usd": [20, 200], "gold_21k": [800, 35000]}. اللي مش مكتوب بياخد الأساسي.'>
          <Textarea dir="ltr" rows={3} value={value("market_bounds")} onChange={(e) => updateField("market_bounds", e.target.value)} />
        </Field>
      </section>

      <section className="grid gap-4 rounded-xl border p-4 md:grid-cols-2">
        <h2 className="font-bold md:col-span-2">البحث الحر في المجال المالي</h2>
        <Field label="المواقع المسموحة" hint="موقع في كل سطر. فاضي = القايمة الأساسية. أي نتيجة من موقع تاني مبتتقبلش.">
          <Textarea dir="ltr" rows={6} value={value("market_search_domains")} onChange={(e) => updateField("market_search_domains", e.target.value)} />
        </Field>
        <Field label="المواضيع المسموحة" hint="كلمات مفصولة بفاصلة أو سطر. السؤال لازم يكون فيه واحدة منها. فاضي = القايمة الأساسية.">
          <Textarea rows={6} value={value("market_search_topics")} onChange={(e) => updateField("market_search_topics", e.target.value)} />
        </Field>
      </section>

      <CertificatesEditor {...props} />
    </div>
  );
}
