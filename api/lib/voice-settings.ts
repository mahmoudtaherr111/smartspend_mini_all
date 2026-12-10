/**
 * One reading of `voice_call_enabled_<plan>` for every place that asks whether a plan has live calls (the call's
 * entitlements, the plan catalog, `pro.myPlan`): on only for an explicit "true". The registry's default is "true" for
 * every plan and `getSystemSettings()` fills it in, so an unsaved setting is still on.
 */
export function voiceEnabledSetting(value: string | undefined): boolean {
  return String(value ?? "").trim().toLowerCase() === "true";
}
