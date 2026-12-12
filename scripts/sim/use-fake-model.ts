/**
 * Adds the simulation's stand-in model (scripts/sim/fake-model.mjs) as the first provider for recording, the AI Center
 * and reports, in a LOCAL database only. With `--remove`, takes it out again.
 *
 *   npx tsx scripts/sim/use-fake-model.ts [--port 3998] [--remove]
 *
 * It writes the same rows the admin console writes when someone adds a provider, so the API reaches the stand-in
 * through its normal provider path. Refuses any DATABASE_URL whose host is not this machine.
 */
import "dotenv/config";
import { eq } from "drizzle-orm";
import { aiModels, aiProviders } from "../../db/schema";
import { invalidateAiConfig } from "../../api/lib/ai-gateway";
import { sealProviderKey } from "../../api/lib/provider-key-crypto";
import { db } from "../../api/queries/connection";

const SLUG = "sim-stand-in";
const PURPOSES = ["classification", "chat", "report", "goal", "business", "sms", "voice_analyst"];

async function main() {
  const host = new URL(process.env.DATABASE_URL || "mysql://localhost").hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    console.error(`Refusing: DATABASE_URL points at ${host}, not this machine. The stand-in model is for a local database only.`);
    process.exit(2);
  }
  const portIndex = process.argv.indexOf("--port");
  const port = portIndex > 0 ? Number(process.argv[portIndex + 1]) : 3998;

  const [existing] = await db.select().from(aiProviders).where(eq(aiProviders.slug, SLUG));
  if (existing) {
    await db.delete(aiModels).where(eq(aiModels.providerId, existing.id));
    await db.delete(aiProviders).where(eq(aiProviders.id, existing.id));
  }
  if (process.argv.includes("--remove")) {
    await invalidateAiConfig();
    console.log("Stand-in model removed.");
    process.exit(0);
  }

  const [inserted] = await db.insert(aiProviders).values({
    slug: SLUG,
    displayName: "Simulation stand-in (local)",
    protocol: "openai",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKeyEncrypted: sealProviderKey("sim-local-key"),
    supportsModelDiscovery: false,
    priority: 0,
  }).$returningId();
  await db.insert(aiModels).values({
    providerId: inserted.id,
    modelId: "sim-model",
    displayName: "Simulation stand-in",
    purposes: PURPOSES,
    allowedTiers: ["free", "pro", "ultra"],
    isDefaultForPurpose: true,
    inputPricePer1M: "0",
    outputPricePer1M: "0",
    cachedPricePer1M: "0",
    supportsFunctionCalling: false,
  });
  await invalidateAiConfig();
  console.log(`Stand-in model added for ${PURPOSES.join(", ")} at http://127.0.0.1:${port}/v1`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
