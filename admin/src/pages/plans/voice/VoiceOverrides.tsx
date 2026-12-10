import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@admin/kit/badge";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { trpc, type RouterOutputs } from "@admin/lib/trpc";
import { Confirm } from "../../../ui/Confirm";
import { LoadError, Loading } from "../../../ui/states";
import { PLAN, count, dayTime, usd, word } from "../../../ui/words";
import { Field, NumberInput, Panel, Select } from "./fields";
import { EMPTY_OVERRIDE, overrideFormFrom, overrideInputFrom, overrideIsEmpty, parsePerson, type OverrideForm } from "./helpers";
import { UserLimits } from "./UserLimits";

type Override = RouterOutputs["voice"]["adminOverrides"]["overrides"][number];

const kind = (type: string): "local" | "oauth" => (type === "oauth" ? "oauth" : "local");
const who = (type: string, id: number) => `${type === "oauth" ? "حساب Google" : "رقم تليفون"} ${id}`;

/** What an exception changes, in a line. */
function summary(row: Override): string[] {
  const parts: string[] = [];
  if (row.enabled === true) parts.push("المكالمة مفتوحة له غصب");
  if (row.enabled === false) parts.push("المكالمة مقفولة عليه");
  if (row.extraMinutesMonth) parts.push(`+${count(row.extraMinutesMonth)} دقيقة في الشهر`);
  if (row.maxCallSeconds !== null) parts.push(`أطول مكالمة ${count(row.maxCallSeconds)} ث`);
  if (row.callsPerDay !== null) parts.push(`${row.callsPerDay ? count(row.callsPerDay) : "من غير حد"} مكالمة في اليوم`);
  if (row.dailyCostCapUsd !== null) parts.push(`سقف اليوم ${Number(row.dailyCostCapUsd) ? usd(row.dailyCostCapUsd) : "من غير سقف"}`);
  if (row.monthlyCostCapUsd !== null) parts.push(`سقف الشهر ${Number(row.monthlyCostCapUsd) ? usd(row.monthlyCostCapUsd) : "من غير سقف"}`);
  if (row.monthlyTokenCap !== null) parts.push(`سقف توكنز ${row.monthlyTokenCap ? count(row.monthlyTokenCap) : "من غير سقف"}`);
  return parts;
}

/** The person's plan and name, so the limits beside the form are worked out for the right plan. */
function useWho(userType: "local" | "oauth", id: number) {
  const person = trpc.adminConsole.person.useQuery({ type: userType, id }, { enabled: id > 0, retry: false });
  return person.data ?? null;
}

/** Exceptions to the plan, one person at a time: the list, the form, and the limits the person has now. */
export function VoiceOverrides({ initialUser }: { initialUser?: string }) {
  const utils = trpc.useUtils();
  const start = parsePerson(initialUser);
  const list = trpc.voice.adminOverrides.useQuery();
  const [form, setForm] = useState<OverrideForm>(start ? { ...EMPTY_OVERRIDE, userType: start.type, userId: String(start.id) } : EMPTY_OVERRIDE);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ userId: number; userType: "local" | "oauth" } | null>(null);
  const prefilled = useRef(false);

  // Arriving from a person's page: fill the form with the exception they already have.
  useEffect(() => {
    if (!start || prefilled.current || !list.data) return;
    prefilled.current = true;
    const row = list.data.overrides.find((entry) => entry.userId === start.id && entry.userType === start.type);
    if (row) setForm(overrideFormFrom(start.type, start.id, row));
  }, [list.data, start]);

  const id = Number(form.userId.trim());
  const valid = Number.isInteger(id) && id > 0;
  const person = useWho(form.userType, valid ? id : 0);
  const existing = list.data?.overrides.find((entry) => entry.userId === id && entry.userType === form.userType);
  const set = (key: keyof OverrideForm) => (value: string) => { setProblem(null); setForm((current) => ({ ...current, [key]: value })); };

  const refresh = () => {
    void utils.voice.adminOverrides.invalidate();
    void utils.voice.adminUserLimits.invalidate();
  };
  const save = trpc.voice.adminSetOverride.useMutation({
    onSuccess: () => { toast.success("الاستثناء اتحفظ وبيسري على المكالمة الجاية"); refresh(); },
    onError: (error) => toast.error(error.message),
  });
  const remove = trpc.voice.adminDeleteOverride.useMutation({
    onSuccess: () => {
      toast.success("الاستثناء اتشال، والشخص رجع لحدود باقته");
      if (removing && removing.userId === id && removing.userType === form.userType) setForm({ ...EMPTY_OVERRIDE, userType: form.userType, userId: form.userId });
      setRemoving(null);
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });

  const submit = () => {
    const result = overrideInputFrom(form);
    if (!result.ok) return setProblem(result.error);
    if (overrideIsEmpty(result.input)) return setProblem("كل الخانات فاضية، يعني مفيش استثناء. اكتب حاجة أو امسح الاستثناء من القايمة.");
    save.mutate(result.input);
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title={existing ? "تعديل استثناء" : "استثناء جديد"} note="الخانة الفاضية = بيمشي على حد باقته. التغيير بيتسجل في سجل الأدمن.">
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="نوع الحساب"><Select label="نوع الحساب" value={form.userType} onChange={(value) => set("userType")(value)} options={[["local", "رقم تليفون"], ["oauth", "حساب Google"]]} /></Field>
              <Field label="رقم المستخدم" hint={valid && person ? <>الشخص: <Link className="text-emerald-700 hover:underline dark:text-emerald-400" to={`/people/${form.userType}/${id}`}>{person.name || "من غير اسم"}</Link> · باقته {word(PLAN, person.plan)}</> : valid ? "ماوصلناش لصاحب الرقم ده." : "الرقم بتاعه في صفحة الشخص (آخر الرابط)."}>
                <Input aria-label="رقم المستخدم" dir="ltr" inputMode="numeric" className="w-36" value={form.userId} onChange={(event) => set("userId")(event.target.value.replace(/\D/g, ""))} />
              </Field>
            </div>
            <Field label="المكالمة">
              <Select label="المكالمة" value={form.enabled} onChange={set("enabled")} options={[["plan", "زي باقته"], ["on", "مفتوحة له غصب"], ["off", "مقفولة عليه"]]} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="دقايق زيادة الشهر ده" hint="بتتضاف على دقايق باقته."><NumberInput label="دقايق زيادة" value={form.extraMinutesMonth} onChange={set("extraMinutesMonth")} unit="دقيقة" /></Field>
              <Field label="أطول مكالمة" hint="فاضي = حد الباقة."><NumberInput label="أطول مكالمة" value={form.maxCallSeconds} onChange={set("maxCallSeconds")} unit="ثانية" /></Field>
              <Field label="مكالمات في اليوم" hint="0 = من غير حد."><NumberInput label="مكالمات في اليوم" value={form.callsPerDay} onChange={set("callsPerDay")} unit="مكالمة" /></Field>
              <Field label="سقف تكلفة اليوم" hint="0 = من غير سقف."><NumberInput label="سقف تكلفة اليوم" decimal value={form.dailyCostCapUsd} onChange={set("dailyCostCapUsd")} unit="$" /></Field>
              <Field label="سقف تكلفة الشهر" hint="0 = من غير سقف."><NumberInput label="سقف تكلفة الشهر" decimal value={form.monthlyCostCapUsd} onChange={set("monthlyCostCapUsd")} unit="$" /></Field>
              <Field label="سقف توكنز الشهر" hint="0 = من غير سقف."><NumberInput label="سقف توكنز الشهر" value={form.monthlyTokenCap} onChange={set("monthlyTokenCap")} unit="توكن" className="w-40" /></Field>
            </div>
            <Field label="ملاحظة" hint="ليه الاستثناء ده (لحد 200 حرف). بتظهر في القايمة.">
              <Input aria-label="ملاحظة" maxLength={200} value={form.note} onChange={(event) => set("note")(event.target.value)} />
            </Field>
            {problem && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-300">{problem}</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={save.isPending}>{save.isPending ? "بيحفظ…" : existing ? "احفظ التعديل" : "احفظ الاستثناء"}</Button>
              {existing && <Button type="button" variant="outline" onClick={() => setForm(overrideFormFrom(form.userType, id, existing))}>رجّع القيم المحفوظة</Button>}
              {existing && <Button type="button" variant="destructive" onClick={() => setRemoving({ userId: id, userType: form.userType })}>امسح الاستثناء</Button>}
              <Button type="button" variant="ghost" onClick={() => { setForm(EMPTY_OVERRIDE); setProblem(null); }}>فاضي</Button>
            </div>
          </form>
        </Panel>

        <Panel title="حدود الشخص دلوقتي" note="اللي المكالمة شايفاه فعلاً: الباقة والاستثناء واللي استهلكه. بتتحدث بعد كل حفظ.">
          {valid ? <UserLimits key={`${form.userType}:${id}:${person?.plan ?? ""}`} userId={id} userType={form.userType} plan={person?.plan ?? undefined} /> : <p className="text-sm text-muted-foreground">اكتب رقم المستخدم تشوف حدوده.</p>}
        </Panel>
      </div>

      <Panel title="كل الاستثناءات" note="الأحدث تعديلًا الأول. اضغط «تعديل» يتحمّل في الفورم.">
        {list.isLoading ? <Loading /> : !list.data ? <LoadError message="ماقدرناش نجيب الاستثناءات." onRetry={() => list.refetch()} /> : list.data.overrides.length === 0 ? (
          <p className="text-sm text-muted-foreground">مفيش استثناءات. كل الناس ماشية على حدود باقتها.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-muted/50 text-muted-foreground">
                <tr>{["مين", "الاستثناء", "ملاحظة", "اتعدل", ""].map((head) => <th key={head} scope="col" className="px-3 py-2.5 text-start font-medium">{head}</th>)}</tr>
              </thead>
              <tbody className="divide-y">
                {list.data.overrides.map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-2 whitespace-nowrap"><Link className="hover:underline" to={`/people/${row.userType}/${row.userId}`}>{who(row.userType, row.userId)}</Link></td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {summary(row).map((part) => <Badge key={part} variant="outline">{part}</Badge>)}
                        {summary(row).length === 0 && <span className="text-muted-foreground">من غير تغيير</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">{row.note ?? "—"}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-xs">{dayTime(row.updatedAt)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <div className="flex gap-1">
                        <Button size="sm" variant="outline" onClick={() => { setProblem(null); setForm(overrideFormFrom(kind(row.userType), row.userId, row)); }}>تعديل</Button>
                        <Button size="sm" variant="ghost" onClick={() => setRemoving({ userId: row.userId, userType: kind(row.userType) })}>مسح</Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Confirm
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
        title="مسح الاستثناء"
        confirmLabel="امسح الاستثناء"
        danger
        busy={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing)}
      >
        {removing && <p>{who(removing.userType, removing.userId)} هيرجع لحدود باقته من المكالمة الجاية، وده بيتسجل في سجل الأدمن. المكالمة الشغالة دلوقتي مش بتتقطع.</p>}
      </Confirm>
    </div>
  );
}
