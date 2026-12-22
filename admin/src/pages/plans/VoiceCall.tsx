import { useSearchParams } from "react-router-dom";
import { Button } from "@admin/kit/button";
import { Switch } from "@admin/kit/switch";
import type { Props } from "./PlanMatrix";
import { VoiceCallsTable } from "./voice/VoiceCallsTable";
import { VoiceOverrides } from "./voice/VoiceOverrides";
import { VoiceProjects } from "./voice/VoiceProjects";
import { VoiceSettings } from "./voice/VoiceSettings";
import { VoiceTotals } from "./voice/VoiceTotals";

const VIEWS = [
  { id: "settings", label: "الإعدادات والحدود" },
  { id: "cost", label: "التكلفة والمكالمات" },
  { id: "exceptions", label: "استثناءات الناس" },
  { id: "projects", label: "مشاريع جوجل" },
] as const;
type View = (typeof VIEWS)[number]["id"];

/**
 * The live call, controlled from here: the kill switch, the plans' limits and every setting (saved with the page's save
 * bar), what calls cost and each call, and exceptions for single people. `?view=exceptions&user=local:12` opens one
 * person's exception, as the person's page links to it.
 */
export function VoiceCall({ formData, updateField }: Props) {
  const [params, setParams] = useSearchParams();
  const asked = params.get("view");
  const view: View = VIEWS.some((entry) => entry.id === asked) ? (asked as View) : "settings";
  const user = params.get("user") ?? undefined;
  const open = (next: View) => {
    const query = new URLSearchParams(params);
    query.set("tab", "voice");
    query.set("view", next);
    if (next !== "exceptions" && next !== "cost") query.delete("user");
    setParams(query, { replace: true });
  };
  const stopped = formData.voice_kill_switch === "true";

  return (
    <div className="space-y-4">
      <section className={`flex items-center justify-between gap-4 rounded-xl border p-4 ${stopped ? "border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/30" : ""}`}>
        <div>
          <h2 className="font-bold">{stopped ? "المكالمات هتقف لكل الناس" : "المكالمات شغالة"}</h2>
          <p className="text-sm text-muted-foreground">
            مفتاح الطوارئ بيرفض أي مكالمة جديدة <strong>وبيقفل المكالمات الشغالة دلوقتي كمان</strong> خلال لحظات، مش بس الجديدة. بيسري بعد ما تدوس «احفظ»، وترجّعه بنفس الطريقة.
          </p>
        </div>
        <Switch checked={!stopped} aria-label="المكالمات شغالة" onCheckedChange={(on) => updateField("voice_kill_switch", String(!on))} />
      </section>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="أقسام المكالمة">
        {VIEWS.map((entry) => (
          <Button key={entry.id} size="sm" role="tab" aria-selected={view === entry.id} variant={view === entry.id ? "default" : "outline"} onClick={() => open(entry.id)}>
            {entry.label}
          </Button>
        ))}
      </div>

      {view === "settings" && <VoiceSettings formData={formData} updateField={updateField} />}
      {view === "cost" && (
        <div className="space-y-4">
          <VoiceTotals />
          <VoiceCallsTable initialUser={user} />
        </div>
      )}
      {view === "exceptions" && <VoiceOverrides initialUser={user} />}
      {view === "projects" && <VoiceProjects />}
    </div>
  );
}
