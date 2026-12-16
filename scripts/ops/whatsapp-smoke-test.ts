/**
 * Post-credentials smoke test for the WhatsApp Business Cloud API integration (decision 0078).
 *
 * Checks, in order:
 * 1. Required Meta Cloud API env variables (`WHATSAPP_CLOUD_ACCESS_TOKEN`, `WHATSAPP_CLOUD_PHONE_NUMBER_ID`,
 *    `WHATSAPP_CLOUD_WABA_ID`, `WHATSAPP_CLOUD_VERIFY_TOKEN`, `WHATSAPP_CLOUD_APP_SECRET`).
 * 2. Live business number metadata (`displayPhoneNumber`, `verifiedName`, `qualityRating`, `messagingLimitTier`).
 * 3. Approval state of all four product templates (`smartspend_verification`, `smartspend_monthly_report`,
 *    `smartspend_payment_reminder`, `smartspend_yearly_report`).
 * 4. Optional live message send when `--to <2010...>` is supplied (inside an open 24h service window), plus
 *    optional `--react-to <wamid>` to verify ✅ reactions and check `pricing.billable` in `whatsapp_messages` afterwards.
 *
 * Usage:
 *   npx tsx scripts/ops/whatsapp-smoke-test.ts
 *   npx tsx scripts/ops/whatsapp-smoke-test.ts --to 201012345678
 *   npx tsx scripts/ops/whatsapp-smoke-test.ts --to 201012345678 --react-to wamid.HBgM...
 */
import "dotenv/config";
import { businessNumber, listTemplates, sendReaction, sendText, whatsAppConfig } from "../../api/lib/whatsapp/client";
import { PRODUCT_TEMPLATES } from "../../api/lib/whatsapp/templates";

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const missingEnv: string[] = [];
  for (const key of [
    "WHATSAPP_CLOUD_ACCESS_TOKEN",
    "WHATSAPP_CLOUD_PHONE_NUMBER_ID",
    "WHATSAPP_CLOUD_WABA_ID",
    "WHATSAPP_CLOUD_VERIFY_TOKEN",
    "WHATSAPP_CLOUD_APP_SECRET",
  ]) {
    if (!process.env[key]?.trim()) missingEnv.push(key);
  }

  const config = whatsAppConfig({
    WHATSAPP_CLOUD_ACCESS_TOKEN: process.env.WHATSAPP_CLOUD_ACCESS_TOKEN,
    WHATSAPP_CLOUD_PHONE_NUMBER_ID: process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID,
    WHATSAPP_CLOUD_WABA_ID: process.env.WHATSAPP_CLOUD_WABA_ID,
    WHATSAPP_CLOUD_API_VERSION: process.env.WHATSAPP_CLOUD_API_VERSION,
  });

  if (!config) {
    console.error(JSON.stringify({ ok: false, step: "env", missingEnv }, null, 2));
    process.exit(1);
  }

  const report: Record<string, unknown> = {
    ok: true,
    checkedAt: new Date().toISOString(),
    missingOptionalOrWebhookEnv: missingEnv,
  };

  // 1. Business number health & tier
  const number = await businessNumber(config);
  report.businessNumber = {
    displayPhoneNumber: number.displayPhoneNumber,
    digits: number.digits,
    verifiedName: number.verifiedName,
    qualityRating: number.qualityRating,
    messagingLimitTier: number.messagingLimitTier ?? "UNASSIGNED",
  };

  // 2. Product template approval status
  if (config.wabaId) {
    const remote = await listTemplates(config);
    const byName = new Map(remote.map((t) => [t.name, t]));
    report.templates = PRODUCT_TEMPLATES.map((tpl) => {
      const found = byName.get(tpl.name);
      return {
        name: tpl.name,
        category: tpl.category,
        status: found?.status ?? "NOT_SUBMITTED",
      };
    });
  } else {
    report.templates = "SKIPPED (WHATSAPP_CLOUD_WABA_ID missing)";
  }

  // 3. Optional live send inside an open 24h window
  const to = argValue("--to");
  if (to) {
    const sent = await sendText(config, to, "اختبار SmartSpend: الاتصال بواتساب شغّال تمام.");
    report.testMessage = { sent: true, messageId: sent.messageId };

    const reactTo = argValue("--react-to");
    if (reactTo) {
      const reacted = await sendReaction(config, to, reactTo, "✅");
      report.testReaction = {
        sent: true,
        messageId: reacted.messageId,
        note: "Check whatsapp_messages.billable after Meta's status webhook arrives to confirm whether reactions are free.",
      };
    }
  }

  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
  process.exit(1);
});
