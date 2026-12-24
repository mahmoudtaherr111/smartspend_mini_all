import { trpc } from "@admin/lib/trpc";

const usd = (value: number) => `$${value > 0 && value < 1 ? value.toFixed(3) : value.toFixed(2)}`;

/** What the saved ceilings would need for the accounts that are active, in the admin's words. */
export function CeilingNeeds() {
  const needs = trpc.adminConsole.aiCeilings.useQuery();
  if (needs.isLoading) return null;
  if (!needs.data) return <p className="mt-3 text-xs text-muted-foreground">ماقدرناش نحسب المطلوب للناس النشطة دلوقتي.</p>;
  const { activeAccounts, general, bank } = needs.data;
  const rows = [
    { label: "سقف الذكاء", need: general },
    { label: "سقف قراية رسايل البنك", need: bank },
  ];
  return (
    <div className="mt-3 rounded-lg bg-muted/50 p-3 text-sm">
      <p className="font-semibold">المطلوب للناس النشطة: {activeAccounts.toLocaleString("en-US")} حساب سجّلوا في آخر 30 يوم</p>
      <ul className="mt-1 space-y-1">
        {rows.map(({ label, need }) => (
          <li key={label} className={need.short ? "text-red-700 dark:text-red-400" : "text-muted-foreground"}>
            {label}:{" "}
            {need.neededUsd === null || need.personDayUsd === null
              ? "مفيش استخدام في آخر 7 أيام نحسب منه."
              : `محتاج ${usd(need.neededUsd)} لو كلهم استخدموه في نفس اليوم (الواحد بيكلف ${usd(need.personDayUsd)} في يومه، وأغلى يوم في الأسبوع كان ${usd(need.highestDayUsd)}). ${
                  need.capUsd <= 0 ? "مفيش سقف دلوقتي." : need.short ? `السقف المحفوظ ${usd(need.capUsd)} أقل منه.` : `السقف المحفوظ ${usd(need.capUsd)} يكفي.`
                }`}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-muted-foreground">بيوصلك تنبيه لما أي سقف يوصل نصه، ولما يوصل 80%، ولما يخلص.</p>
    </div>
  );
}
