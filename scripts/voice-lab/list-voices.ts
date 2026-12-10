/**
 * Lists Google's prebuilt Live voices for a language (default Egyptian Arabic), with the admin's first key:
 *   npx tsx scripts/voice-lab/list-voices.ts [ar-EG]
 * The ids printed here are what `voice_v3_voices` (admin) offers the app. The key is never printed.
 */
import * as dotenv from "dotenv";

dotenv.config();

async function main() {
  const language = process.argv[2] ?? "ar-EG";
  const { getSystemSettings } = await import("../../api/lib/settings-cache");
  const settings = await getSystemSettings();
  const key = settings.ai_api_key || process.env.GEMINI_API_KEY || "";
  let token = "";
  const voices: Array<Record<string, string>> = [];
  for (let page = 0; page < 20; page++) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/voices?type=prebuilt&pageSize=1000${token ? `&pageToken=${token}` : ""}`,
      { headers: { "x-goog-api-key": key } },
    );
    const body = (await res.json()) as { voices?: Array<Record<string, string>>; nextPageToken?: string };
    voices.push(...(body.voices ?? []));
    token = body.nextPageToken ?? "";
    if (!token) break;
  }
  const picked = voices.filter((v) => v.language_code === language);
  console.log(`total ${voices.length}, ${language}: ${picked.length}`);
  for (const v of picked) {
    console.log([v.id, v.gender, v.pitch, v.persona, v.context, String(v.description ?? "").slice(0, 120)].join(" | "));
  }
  process.exit(0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
