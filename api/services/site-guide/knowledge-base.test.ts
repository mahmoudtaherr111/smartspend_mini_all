/**
 * The guide is held to the phone app: every screen a topic names must still carry that exact name in the app's Arabic
 * strings, every route must still exist, and every tab and every «المزيد» and settings entry must have a topic. A
 * change to the app that breaks a step fails here, before the assistant tells anyone to tap a button that is gone.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SITE_GUIDE_CHUNKS } from "./knowledge-base";
import { SITE_GUIDE_ENGLISH } from "./english";
import { searchSiteGuide } from "./retriever";
import { appHelpTool, appHelpTopicTool, topicRoute } from "../voice/brain/tools/app-help";

const APP = join(__dirname, "../../../mobile/app/lib/src");
const strings = JSON.parse(readFileSync(join(APP, "l10n/app_ar.arb"), "utf8")) as Record<string, unknown>;

function dartFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? dartFiles(path) : name.endsWith(".dart") ? [path] : [];
  });
}

/** Every literal `static const path = '...'` of the app's screens, and the router's own top-level paths. */
const routes = new Set([
  ...dartFiles(APP).flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/static const path = '([^'$]+)';/g)].map((match) => match[1]),
  ),
  ...[...readFileSync(join(APP, "routing/app_router.dart"), "utf8").matchAll(/path: '(\/[^'$]*)'/g)].map((match) => match[1]),
]);

/** Menu entries' title keys (not subtitles) in a screen file. */
function entryTitles(file: string): string[] {
  const source = readFileSync(join(APP, file), "utf8");
  return [...source.matchAll(/(?<![a-zA-Z])title: l10n\.([a-zA-Z0-9]+)/g)].map((match) => match[1]);
}

/** Section headings and entries with nothing to explain ("about the app"). */
const NOT_TOPICS = new Set([
  "moreMoneySection",
  "calPlanAndRewards",
  "moreAppSection",
  "calAccount",
  "calNotificationsAndAppearance",
  "calAboutSmartspend",
]);

const english = JSON.parse(readFileSync(join(APP, "l10n/app_en.arb"), "utf8")) as Record<string, unknown>;

const covered = new Set(SITE_GUIDE_CHUNKS.flatMap((chunk) => chunk.screens.map((screen) => screen.key)));

describe("the app guide", () => {
  it("has the same steps in English, with the screens' English names", () => {
    const wrong = SITE_GUIDE_CHUNKS.flatMap((chunk) => {
      const topic = SITE_GUIDE_ENGLISH[chunk.id];
      if (!topic) return [`${chunk.id}: no English`];
      const text = [topic.title, ...topic.steps].join(" ");
      return [
        ...(topic.steps.length === chunk.steps.length ? [] : [`${chunk.id}: ${topic.steps.length} steps of ${chunk.steps.length}`]),
        ...(/[\u0600-\u06FF]/.test(text) ? [`${chunk.id}: Arabic left in the English`] : []),
        ...chunk.screens
          .filter((screen) => chunk.steps.some((step) => step.includes(`«${screen.name}»`)))
          .filter((screen) => !text.includes(String(english[screen.key])))
          .map((screen) => `${chunk.id}: ${screen.key} is “${String(english[screen.key])}” in English`),
      ];
    });
    expect(wrong).toEqual([]);
  });

  it("names every screen exactly as the app shows it", () => {
    const wrong = SITE_GUIDE_CHUNKS.flatMap((chunk) =>
      chunk.screens
        .filter((screen) => strings[screen.key] !== screen.name)
        .map((screen) => `${chunk.id}: ${screen.key} is «${String(strings[screen.key])}», the guide says «${screen.name}»`),
    );
    expect(wrong).toEqual([]);
  });

  it("opens only routes the app has", () => {
    const missing = SITE_GUIDE_CHUNKS.flatMap((chunk) =>
      chunk.screens.filter((screen) => screen.route && !routes.has(screen.route)).map((screen) => `${chunk.id}: ${screen.route}`),
    );
    expect(missing).toEqual([]);
  });

  it("lists every screen its steps quote, and quotes no screen it does not list", () => {
    const problems = SITE_GUIDE_CHUNKS.flatMap((chunk) => {
      const text = [chunk.content, ...chunk.steps].join(" ");
      const quoted = new Set([...text.matchAll(/«([^»]+)»/g)].map((match) => match[1]));
      const listed = new Set(chunk.screens.map((screen) => screen.name));
      const examples = [...quoted].filter((name) => !listed.has(name) && !/\d|[٠-٩]/.test(name) && !name.includes(" "));
      return [
        ...chunk.screens.filter((screen) => !quoted.has(screen.name)).map((screen) => `${chunk.id}: lists «${screen.name}» but never names it`),
        ...examples.map((name) => `${chunk.id}: quotes «${name}» without listing it`),
      ];
    });
    expect(problems).toEqual([]);
  });

  it("has a topic for every tab, every «المزيد» entry and every settings entry", () => {
    const entries = [
      ...["navRecord", "navStats", "navAi", "navCalendar", "navMore"],
      ...entryTitles("features/more/more_screen.dart"),
      ...entryTitles("features/more/settings_screen.dart"),
    ].filter((key) => !NOT_TOPICS.has(key));
    expect(entries.filter((key) => !covered.has(key))).toEqual([]);
  });

  it("finds the right topic for everyday questions", () => {
    const cases: Array<[string, string]> = [
      ["ازاي اخلي رسايل البنك تتسجل لوحدها", "expenses:bank_messages"],
      ["ازاي اعمل ميزانية للأكل", "budgets:create"],
      ["ازاي اغير يوم بداية شهري", "settings:money_month"],
      ["ازاي اسجل ان صاحبي مديون لي ب 500", "people:debts"],
      ["فين الاقساط", "commitments:add"],
      ["ازاي أضيف محفظة فودافون كاش", "wallet:add_wallet"],
      ["ازاي أعمل هدف ادخار لعربية", "goals:create_goal"],
      ["ازاي امسح عملية غلط", "expenses:edit"],
      ["ازاي اصدر بياناتي اكسل", "settings:export"],
      ["ازاي الغي الاشتراك", "plans:subscription"],
      ["ازاي اربط الواتساب بحسابي", "whatsapp:link"],
    ];
    const misses = cases
      .map(([question, id]) => [question, id, searchSiteGuide(question, 1).chunks[0]?.id] as const)
      .filter(([, id, found]) => found !== id);
    expect(misses).toEqual([]);
  });
});

describe("app_help", () => {
  const ctx = {} as Parameters<typeof appHelpTool.run>[1];

  it("answers a named topic with its steps and its screen", async () => {
    const result = await appHelpTopicTool.run({ topic: "budgets:create" }, ctx);
    expect(result.response).toMatchObject({ ok: true, found: true });
    expect(result.card).toMatchObject({ kind: "guide", route: "/more/budgets" });
  });

  it("offers every topic in the text channels' declaration and keeps the call's declaration free of them", () => {
    const topicSchema = (appHelpTopicTool.declaration.parameters as { properties: { topic: { enum: string[] } } }).properties.topic;
    expect(topicSchema.enum).toEqual(SITE_GUIDE_CHUNKS.map((chunk) => chunk.id));
    expect(JSON.stringify(appHelpTool.declaration)).not.toContain("budgets:create");
  });

  it("never opens a route with a parameter, and opens only routes the app has", () => {
    for (const chunk of SITE_GUIDE_CHUNKS) {
      const route = topicRoute(chunk);
      expect(route ?? "").not.toContain(":");
      if (route) expect(routes.has(route)).toBe(true);
    }
  });
});
