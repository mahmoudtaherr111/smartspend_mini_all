import { trpc } from "@admin/lib/trpc";
import { PLAN } from "../../ui/words";
import { PLANS, type Plan } from "./PlanMatrix";
import { recordingReachOf, type Reach } from "./recording-reach";

/** Enough finished recordings in the last 30 days to trust their average over the code's estimate. */
const MIN_MEASURED = 20;

const count = (value: number) => value.toLocaleString("en-US");

/** A number the admin typed, else what the server applies today. */
function value(formData: Record<string, string>, key: string, applied: number): number {
  const typed = formData[key];
  if (typed === undefined || typed === "") return applied;
  const parsed = Number(typed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : applied;
}

function say(reach: Reach, monthly: number): { tone: string; text: string } {
  switch (reach.state) {
    case "off": return { tone: "text-muted-foreground", text: "التسجيل الذكي مقفول للباقة دي." };
    case "short": return { tone: "text-red-700 dark:text-red-400", text: `التوكنز هتخلص قبل حد الـ${count(monthly)} تسجيل. عشان تكفي محتاج حوالي ${count(reach.needed)} توكن.` };
    case "tokens_decide": return { tone: "text-amber-700 dark:text-amber-400", text: "من غير حد للتسجيلات، فالتوكنز هي اللي بتحدد." };
    case "enough": return { tone: "text-emerald-700 dark:text-emerald-400", text: `التوكنز تكفي الـ${count(monthly)} تسجيل.` };
  }
}

/**
 * How many smart recordings each plan's monthly tokens really allow, next to the plan's recording limits, so the
 * admin never sets a token limit that ends recording long before the promised number.
 */
export function RecordingReach({ formData }: { formData: Record<string, string> }) {
  const reach = trpc.adminConsole.recordingReach.useQuery();
  if (!reach.data) return null;
  const { reserve, limits, measured, promptDetail } = reach.data;
  const trusted = measured.requests >= MIN_MEASURED;

  const rows = PLANS.map((plan: Plan) => {
    const tokens = value(formData, `recording_monthly_token_limit_${plan}`, limits[plan].tokens);
    const monthly = value(formData, `recording_monthly_request_limit_${plan}`, limits[plan].monthly);
    const result = recordingReachOf({ tokens, monthly, reserve: reserve[plan], each: trusted ? measured.tokens : reserve[plan] });
    return { plan, recordings: result.recordings, status: say(result, monthly) };
  });

  return (
    <section className="rounded-xl border p-4" aria-labelledby="recording-reach">
      <h3 id="recording-reach" className="font-bold">التوكنز دي تكفي كام تسجيل ذكي؟</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        التسجيل الواحد بيحجز حوالي {count(reserve.free)} توكن قبل ما الموديل يرد (التعليمات {promptDetail === "compact" ? "المختصرة" : "الكاملة"})،
        {trusted
          ? ` والمتوسط اللي اتحسب فعلًا آخر 30 يوم ${count(measured.tokens)} توكن من ${count(measured.requests)} تسجيل.`
          : " ومفيش تسجيلات كفاية آخر 30 يوم نحسب منها المتوسط، فالحساب بالحجز ده (أقل عدد ممكن)."}
        {" "}الرقم بيتغيّر وإنت بتكتب، قبل الحفظ.
      </p>
      <ul className="mt-3 space-y-2 text-sm">
        {rows.map((row) => (
          <li key={row.plan} className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-semibold">{PLAN[row.plan]}:</span>
            <span>حوالي {count(row.recordings)} تسجيل في الشهر.</span>
            <span className={row.status.tone}>{row.status.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
