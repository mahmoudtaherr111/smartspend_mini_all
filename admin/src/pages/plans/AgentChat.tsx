import { useState } from "react";
import { trpc } from "@admin/lib/trpc";
import { Switch } from "@admin/kit/switch";
import { LoadError, Loading } from "../../ui/states";
import { count } from "../../ui/words";
import { PlanMatrix, type Props, type Row } from "./PlanMatrix";
import { Field, NumberInput, Panel, PeriodPicker, Select, Stat } from "./voice/fields";

const ALL_ON = { free: true, pro: true, ultra: true };

const LIMITS: Row[] = [
  { kind: "switch", label: "الشات متاح", key: (plan) => `chatbot_enabled_${plan}`, fallback: ALL_ON },
  { kind: "number", label: "رسايل الشات في اليوم", hint: "الشات والواتساب مع بعض. 0 = من غير حد.", key: (plan) => `chatbot_daily_limit_${plan}`, unit: "رسالة" },
  { kind: "number", label: "سقف تكلفة المساعد في الشهر", hint: "الشات والواتساب مع بعض، من سجل التكلفة. 0 = من غير سقف.", key: (plan) => `agent_monthly_budget_egp_${plan}`, unit: "جنيه" },
  {
    kind: "select",
    label: "أعمق تحليل",
    hint: "لما السؤال محتاج حسابات وخطة، المساعد بيستعين بالمحلل لحد العمق ده.",
    key: (plan) => `agent_analysis_level_${plan}`,
    options: [["", "خفيف للمجاني ومتوسط للباقي"], ["off", "مقفول"], ["low", "خفيف"], ["medium", "متوسط"], ["high", "عميق"]],
  },
  { kind: "switch", label: "المساعد على الواتساب", key: (plan) => `feature_whatsapp_chat_${plan}`, fallback: ALL_ON },
  { kind: "switch", label: "الفويس نوت على الواتساب", key: (plan) => `feature_whatsapp_voice_notes_${plan}`, fallback: ALL_ON },
  { kind: "number", label: "رسايل الواتساب في اليوم", hint: "0 = من غير حد.", key: (plan) => `whatsapp_daily_messages_${plan}`, unit: "رسالة" },
];

const PURPOSE: Record<string, string> = {
  reply: "ردود المساعد",
  reaction: "✅ على التسجيل",
  report: "التقارير",
  verification: "أكواد الدخول",
  reminder: "التذكيرات",
  admin_direct: "رسايل الأدمن",
  broadcast: "البث",
};

function egp(value: number): string {
  return `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })} ج`;
}

/** What the assistant cost and did in a period, from `adminAgent.stats` (counts and money, never words). */
function AgentStats() {
  const [days, setDays] = useState<1 | 7 | 30 | 90>(30);
  const stats = trpc.adminAgent.stats.useQuery({ days });
  if (stats.isLoading) return <Loading />;
  if (!stats.data) return <LoadError message="ماقدرناش نجيب أرقام المساعد." onRetry={() => stats.refetch()} />;
  const data = stats.data;
  const sentByPurpose = new Map<string, { messages: number; billed: number; egp: number }>();
  for (const row of data.whatsappSent) {
    const entry = sentByPurpose.get(row.purpose) ?? { messages: 0, billed: 0, egp: 0 };
    entry.messages += row.messages;
    if (row.billable) entry.billed += row.messages;
    entry.egp += row.egp;
    sentByPurpose.set(row.purpose, entry);
  }
  const failed = data.whatsappReceived.filter((row) => row.status === "failed").reduce((sum, row) => sum + row.messages, 0);
  const received = data.whatsappReceived.reduce((sum, row) => sum + row.messages, 0);
  return (
    <Panel title="التكلفة والاستخدام" actions={<PeriodPicker value={days} options={[1, 7, 30, 90] as const} onChange={setDays} />}>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {["chat", "whatsapp"].map((channel) => {
          const row = data.models.find((entry) => entry.channel === channel);
          return (
            <Stat
              key={channel}
              label={channel === "chat" ? "موديل الشات" : "موديل الواتساب"}
              value={egp(row?.egp ?? 0)}
              hint={row ? `${count(row.people)} شخص، ${egp(row.egpPerPerson)} للشخص، ${Math.round(row.cachedShare * 100)}% من المدخلات من الكاش` : "مفيش استخدام"}
            />
          );
        })}
        <Stat label="حسابات ربطت الواتساب" value={count(data.linkedAccounts)} hint={`${count(data.reportsConsent)} وافقوا على التقارير`} />
        <Stat label="رسايل واتساب بفلوس الشهر ده" value={count(data.whatsappMonth.billed)} hint={data.whatsappMonth.ceiling ? `السقف ${count(data.whatsappMonth.ceiling)}` : "من غير سقف"} />
        <Stat label="رسايل وصلتنا" value={count(received)} hint={failed ? `${count(failed)} ماتعالجتش` : "كلها اتعالجت"} />
      </dl>
      <h3 className="mb-1 mt-4 text-sm font-semibold">جودة الردود</h3>
      {data.quality.answers === 0 ? (
        <p className="text-xs text-muted-foreground">مفيش ردود متسجل معاها قياس في الفترة دي.</p>
      ) : (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="متوسط وقت الرد" value={`${(data.quality.averageMs / 1000).toFixed(1)} ث`} hint={`${count(data.quality.slow)} من ${count(data.quality.answers)} أبطأ من 8 ثواني`} />
          <Stat label="رقم اتمسك واتصلّح" value={count(data.quality.held)} hint={`${count(data.quality.repaired)} اتكتبوا تاني برقم موثّق`} />
          <Stat label="ردود مقطوعة أو فاضية" value={count(data.quality.truncated + data.quality.fallback)} hint={`${count(data.quality.failed)} رسالة فشلت`} />
          <Stat label="قالوا الرد غلط" value={count(data.quality.saidWrong)} hint={`من ${count(data.quality.userMessages)} رسالة من الناس`} />
        </dl>
      )}
      <h3 className="mb-1 mt-4 text-sm font-semibold">رسايل الواتساب اللي بعتناها</h3>
      {sentByPurpose.size === 0 ? (
        <p className="text-xs text-muted-foreground">مفيش رسايل في الفترة دي.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {[...sentByPurpose.entries()].map(([purpose, entry]) => (
            <li key={purpose} className="flex justify-between gap-4">
              <span>{PURPOSE[purpose] ?? purpose}</span>
              <span className="num">
                {count(entry.messages)} رسالة، {count(entry.billed)} بفلوس، {egp(entry.egp)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Meta بتقول في كل رسالة لو اتحاسبت ولا لأ. الرسالة اللي لسه ماوصلش حالتها مش محسوبة. علامة ✅ لو طلعت ببلاش هتلاقي «0 بفلوس» قدامها.
      </p>
    </Panel>
  );
}

/**
 * The assistant in the chat and on WhatsApp (decisions 0077–0079): which engine answers, its limits per plan, how
 * WhatsApp acknowledges and paces, the reports, and what it all cost. Saved with the page's save bar.
 */
export function AgentChat({ formData, updateField }: Props) {
  const autoSaveOn = (formData.understanding_auto_save ?? "true") !== "false";
  const value = (key: string, fallback: string) => formData[key] ?? fallback;
  return (
    <div className="space-y-4">
      <section className="flex items-center justify-between gap-4 rounded-xl border p-4">
        <div>
          <h2 className="font-bold">الحفظ التلقائي للعمليات الواضحة</h2>
          <p className="text-sm text-muted-foreground">
            المساعد الموحّد شغّال للشات والواتساب بنفس أدوات المكالمة. لما الحفظ التلقائي شغّال، أي مصروف واضح بيتسجل فورًا مع إيصال وزرار تراجع.
          </p>
        </div>
        <Switch checked={autoSaveOn} aria-label="الحفظ التلقائي" onCheckedChange={(on) => updateField("understanding_auto_save", String(on))} />
      </section>

      <PlanMatrix formData={formData} updateField={updateField} title="حدود المساعد لكل باقة" rows={LIMITS} />

      <Panel title="طريقة الشغل">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="أقصى خطوات في الرد" hint="كل خطوة نداء للموديل؛ بعدها بيجاوب من اللي قراه.">
            <NumberInput value={value("agent_max_steps", "6")} onChange={(next) => updateField("agent_max_steps", next)} unit="خطوة" />
          </Field>
          <Field label="أدوار المحادثة اللي بيقراها" hint="أكتر = بيفتكر أكتر وبيكلف أكتر.">
            <NumberInput value={value("agent_history_turns", "8")} onChange={(next) => updateField("agent_history_turns", next)} unit="دور" />
          </Field>
          <Field label="دقايق التراجع السريع" hint="زرار «تراجع» في الإيصال بيشتغل المدة دي من غير جملة تأكيد.">
            <NumberInput value={value("agent_undo_minutes", "10")} onChange={(next) => updateField("agent_undo_minutes", next)} unit="دقيقة" />
          </Field>
          <Field label="موديل جيميناي الاحتياطي" hint="لو مفيش موديل محدد للشات في «إعداد الذكاء». فاضي = gemini-3.5-flash-lite (قرار 0081).">
            <input className="w-64 rounded-md border px-2 py-1" dir="ltr" value={value("agent_gemini_model", "")} onChange={(event) => updateField("agent_gemini_model", event.target.value)} />
          </Field>
        </div>
      </Panel>

      <Panel title="الواتساب" note="الموديلات نفسها من «إعداد الذكاء» (غرض الشات). مفاتيح Meta في ملف .env على السيرفر.">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="المساعد على الواتساب شغال">
            <Switch checked={value("whatsapp_agent_enabled", "true") !== "false"} onCheckedChange={(on) => updateField("whatsapp_agent_enabled", String(on))} />
          </Field>
          <Field label="رقم الواتساب بتاعنا" hint="بالأرقام الدولية (2010…)، للرابط اللي التطبيق بيفتحه عشان المستخدم يربط.">
            <input className="w-64 rounded-md border px-2 py-1" dir="ltr" value={value("whatsapp_business_number", "")} onChange={(event) => updateField("whatsapp_business_number", event.target.value.replace(/[^\d]/g, ""))} />
          </Field>
          <Field label="تأكيد التسجيل" hint="✅ على رسالته والتفاصيل إشعار (الأرخص)، أو رسالة فيها زرار تراجع، أو الاتنين. من غير إشعار بيبعت رسالة.">
            <Select
              value={value("whatsapp_ack_mode", "reaction")}
              onChange={(next) => updateField("whatsapp_ack_mode", next)}
              options={[["reaction", "✅ وإشعار"], ["text", "رسالة بزرار تراجع"], ["both", "الاتنين"]]}
            />
          </Field>
          <Field label="استنى قبل الرد" hint="لو بعت كذا رسالة ورا بعض بيرد عليهم مرة واحدة.">
            <NumberInput value={value("whatsapp_debounce_ms", "1500")} onChange={(next) => updateField("whatsapp_debounce_ms", next)} unit="مللي" />
          </Field>
          <Field label="وقت الكتابة" hint="أقل وأكتر وقت بيبان فيه «بيكتب»، وزيادة لكل حرف في الرد.">
            <div className="flex flex-wrap gap-2">
              <NumberInput value={value("whatsapp_typing_min_ms", "900")} onChange={(next) => updateField("whatsapp_typing_min_ms", next)} unit="أقل" />
              <NumberInput value={value("whatsapp_typing_max_ms", "3500")} onChange={(next) => updateField("whatsapp_typing_max_ms", next)} unit="أكتر" />
              <NumberInput value={value("whatsapp_typing_ms_per_char", "12")} onChange={(next) => updateField("whatsapp_typing_ms_per_char", next)} unit="لكل حرف" />
            </div>
          </Field>
          <Field label="الرد على رقم مش مربوط" hint="رسالة واحدة توجّهه للتطبيق، مرة كل كام يوم.">
            <NumberInput value={value("whatsapp_unlinked_reply_days", "7")} onChange={(next) => updateField("whatsapp_unlinked_reply_days", next)} unit="يوم" />
          </Field>
          <Field label="سقف رسايل الواتساب اللي بفلوس في الشهر" hint="عند السقف المساعد بيقف (وكل واحد بيبعت بيتقال له مرة في اليوم) والحملات بتستنى يومين بالكتير، والأكواد والتقارير والتذكيرات مكملة. تنبيه عند 80% وعند السقف. 0 = من غير سقف.">
            <NumberInput value={value("whatsapp_monthly_billed_ceiling", "0")} onChange={(next) => updateField("whatsapp_monthly_billed_ceiling", next)} unit="رسالة" />
          </Field>
          <Field label="سقف رسايل الواتساب اليومي للمنصة" hint="إجمالي الرسايل الصادرة في اليوم كله لحماية الفاتورة. 0 = من غير سقف.">
            <NumberInput value={value("whatsapp_global_daily_cap", "5000")} onChange={(next) => updateField("whatsapp_global_daily_cap", next)} unit="رسالة" />
          </Field>
        </div>
      </Panel>

      <Panel title="التقارير على الواتساب" note="بتتبعت يوم ما شهر كل واحد المالي يقفل، للي وافق على التقارير وباقته فيها «التقرير على واتساب».">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="التقارير شغالة">
            <Switch checked={value("whatsapp_reports_enabled", "true") !== "false"} onCheckedChange={(on) => updateField("whatsapp_reports_enabled", String(on))} />
          </Field>
          <Field label="التقرير السنوي" hint="في ذكرى أول اشتراك مدفوع.">
            <Switch checked={value("whatsapp_yearly_report_enabled", "true") !== "false"} onCheckedChange={(on) => updateField("whatsapp_yearly_report_enabled", String(on))} />
          </Field>
          <Field label="من الساعة" hint="بتوقيت القاهرة، لحد 9 بالليل.">
            <NumberInput value={value("whatsapp_report_hour", "10")} onChange={(next) => updateField("whatsapp_report_hour", next)} unit="الساعة" />
          </Field>
          <Field label="أقصى تقارير في الساعة" hint="حجم الدفعة الواحدة في كل تشغيل ساعي.">
            <NumberInput value={value("whatsapp_report_max_per_run", "200")} onChange={(next) => updateField("whatsapp_report_max_per_run", next)} unit="تقرير" />
          </Field>
          <Field label="سقف التقارير اليومي" hint="إجمالي التقارير الشهرية في اليوم الواحد (بتوقيت القاهرة) عبر كل التشغيلات. فاضي = من غير سقف يومي (من غير توثيق Meta الحد 250 شخص في اليوم).">
            <NumberInput value={value("whatsapp_report_daily_limit", "")} onChange={(next) => updateField("whatsapp_report_daily_limit", next)} unit="تقرير" />
          </Field>
        </div>
      </Panel>

      <AgentStats />
    </div>
  );
}
