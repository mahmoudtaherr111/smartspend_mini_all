import type { ReactNode } from "react";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1 text-sm">
      <span className="font-semibold">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

export function Select({ value, onChange, options, label }: { value: string; onChange: (value: string) => void; options: [string, string][]; label?: string }) {
  return (
    <select aria-label={label} className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
    </select>
  );
}

/** A number box that keeps only digits (and a dot when `decimal`), with its unit beside it. */
export function NumberInput({ value, onChange, decimal, unit, label, className = "w-32" }: { value: string; onChange: (value: string) => void; decimal?: boolean; unit?: string; label?: string; className?: string }) {
  return (
    <span className="flex items-center gap-1">
      <Input aria-label={label} dir="ltr" inputMode="decimal" className={className} value={value} onChange={(e) => onChange(e.target.value.replace(decimal ? /[^\d.]/g : /[^\d]/g, ""))} />
      {unit && <span className="text-xs text-muted-foreground">{unit}</span>}
    </span>
  );
}

export function Panel({ title, note, actions, children, className = "" }: { title: string; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border p-4 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-bold">{title}</h2>
          {note && <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>}
        </div>
        {actions}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-lg bg-muted/40 p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="num text-lg font-bold">{value}</dd>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** Days to look back, as buttons. */
export function PeriodPicker<T extends number>({ value, options, onChange }: { value: T; options: readonly T[]; onChange: (value: T) => void }) {
  return (
    <div className="flex gap-1" role="group" aria-label="الفترة">
      {options.map((days) => (
        <Button key={days} type="button" size="sm" aria-pressed={value === days} variant={value === days ? "default" : "outline"} onClick={() => onChange(days)}>
          {days === 1 ? "النهارده" : `${days} يوم`}
        </Button>
      ))}
    </div>
  );
}
