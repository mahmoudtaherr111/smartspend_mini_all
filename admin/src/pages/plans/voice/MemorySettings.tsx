import { Switch } from "@admin/kit/switch";
import type { Props } from "../PlanMatrix";
import { Field, NumberInput, Panel } from "./fields";

type NumberSetting = { key: string; label: string; hint: string; fallback: string; unit: string; max?: number };

// Defaults mirror the server's registry, so the box shows what is in force even before the key is saved.
const SIZES: NumberSetting[] = [
  { key: "memory_cap_profile", label: "حقائق الملف الشخصي", hint: "أكتر عدد حقايق ثابتة عن المستخدم (شغله، أسرته، ظروفه).", fallback: "20", unit: "حقيقة" },
  { key: "memory_cap_threads", label: "مواضيع مفتوحة", hint: "حاجات لسه بتتابع معاه (هدف، قسط، قرار).", fallback: "10", unit: "موضوع" },
  { key: "memory_cap_boundaries", label: "حدود وتفضيلات", hint: "حاجات طلب ما نكلمش فيها أو طريقة معينة في الكلام.", fallback: "10", unit: "حد" },
  { key: "memory_cap_notes", label: "ملاحظات", hint: "تفاصيل صغيرة مفيدة.", fallback: "20", unit: "ملاحظة" },
  { key: "memory_episodes_detailed", label: "مكالمات أخيرة بتفاصيلها", hint: "آخر مكالمات بتفضل بملخص كامل.", fallback: "5", unit: "مكالمة" },
  { key: "memory_episode_digests_max", label: "ملخصات المكالمات الأقدم", hint: "الأقدم من كده بيتضغط في ملخصات قصيرة، وده أقصى عددها.", fallback: "12", unit: "ملخص" },
  { key: "memory_brief_chars", label: "طول ملخص بداية المكالمة", hint: "اللي المساعد بيقراه أول ما المكالمة تبدأ. أطول = بيفتكر أكتر لكن تكلفة أعلى.", fallback: "1600", unit: "حرف" },
];

const NIGHTLY: NumberSetting[] = [
  { key: "memory_consolidation_hour", label: "ساعة التنظيم (بتوقيت القاهرة)", hint: "من 0 لـ 23. الأفضل وقت هادي.", fallback: "3", unit: "الساعة", max: 23 },
  { key: "memory_consolidation_max_users", label: "أقصى ناس في الليلة", hint: "الزيادة بتتأجل لليلة اللي بعدها.", fallback: "300", unit: "مستخدم" },
  { key: "memory_digest_max_calls", label: "أقصى مكالمات في ملخص واحد", fallback: "40", unit: "مكالمة", hint: "حد أمان لحجم الملخص الواحد." },
  { key: "memory_inactive_retention_days", label: "أيام الاحتفاظ بذاكرة اللي سكت", hint: "بعد المدة دي من غير مكالمات، بتتنضف.", fallback: "30", unit: "يوم" },
];

/** What the assistant remembers about a caller: how much of each kind, and the nightly tidy-up that keeps it small. */
export function MemorySettings({ formData, updateField }: Props) {
  const read = (setting: NumberSetting) => formData[setting.key] ?? setting.fallback;
  const write = (setting: NumberSetting) => (value: string) => updateField(setting.key, setting.max !== undefined && value !== "" ? String(Math.min(setting.max, Number(value))) : value);
  const enabledRaw = formData.memory_consolidation_enabled;
  const enabled = enabledRaw === "false" ? false : true;
  const box = (setting: NumberSetting) => (
    <Field key={setting.key} label={setting.label} hint={`${setting.hint} (الافتراضي ${setting.fallback})`}>
      <NumberInput label={setting.label} value={read(setting)} onChange={write(setting)} unit={setting.unit} />
    </Field>
  );
  return (
    <Panel title="ذاكرة المساعد" note="اللي لوجي وحازم بيفتكروه عن المستخدم بين المكالمات والشات. كل قسم له سقف عشان الذاكرة ماتكبرش وتغلّي المكالمة.">
      <div className="grid gap-4 md:grid-cols-3">{SIZES.map(box)}</div>
      <h3 className="mt-5 mb-2 text-sm font-semibold">التنظيم الليلي</h3>
      <div className="grid gap-4 md:grid-cols-3">
        <div className="flex items-start gap-3 rounded-lg bg-muted/40 p-3 text-sm">
          <Switch checked={enabled} aria-label="التنظيم الليلي شغال" onCheckedChange={(on) => updateField("memory_consolidation_enabled", String(on))} />
          <div>
            <div className="font-semibold">التنظيم الليلي شغال</div>
            <div className="text-xs text-muted-foreground">بيدمج الحقايق المتكررة ويضغط المكالمات القديمة ويشيل المتعارض.</div>
          </div>
        </div>
        {NIGHTLY.map(box)}
      </div>
    </Panel>
  );
}
