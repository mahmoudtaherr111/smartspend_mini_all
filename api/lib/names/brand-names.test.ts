import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SEED_SUBSCRIPTIONS } from "../capture/seed-subscriptions";
import { GENERIC_NAME_WORDS, buildBrandIndex, findBrand, nameKeys, namesBrand, type BrandEntry } from "./brand-names";
import { foldName, nameIn } from "./name-key";

const entries: BrandEntry[] = SEED_SUBSCRIPTIONS.map((seed) => ({ ...seed, kind: seed.kind ?? "service", status: seed.status ?? "active" }));
const index = buildBrandIndex(entries);

/**
 * How people say a commitment, and the catalog entry it must reach (null: no entry, never a guess). The words are the
 * ones from the reports (decision 0074): split names, spelled-out letters, a typo, a product of the company, Arabic for
 * an English name and back, and everyday words that must not become a brand.
 */
const VARIANTS: Array<[text: string, slug: string | null]> = [
  ["ChatGPT", "chatgpt"], ["اشتراك شات جي بي تي", "chatgpt"], ["تشات جي بي تي", "chatgpt"], ["chat gpt", "chatgpt"],
  ["شات جبت", "chatgpt"], ["جي بي تي", "chatgpt"], ["GPT", "chatgpt"],
  ["كلود", "claude"], ["كلاود", "claude"], ["كلود كود", "claude"], ["claude code", "claude"],
  ["iCloud", "icloud"], ["اي كلاود", "icloud"],
  ["نتفليكس", "netflix"], ["نتفلكس", "netflix"], ["Netflix", "netflix"], ["اشتراك نتفليكس", "netflix"],
  ["او اس ان", "osn_plus"], ["OSN", "osn_plus"], ["فاتورة وي", "we"],
  ["جيت هب كوبايلوت", "github_copilot"], ["اوفيس", "microsoft_365"], ["بلاي ستيشن", "playstation_plus"],
  ["فاتورة فودافون", "vodafone_eg"], ["قسط فرصه", "forsa"], ["قسط فاليو", "valu"], ["قسط سهولة", "souhoola"], ["Souhoola", "souhoola"],
  ["يوتيوب", "youtube_premium"], ["يوتيوب ميوزك", "youtube_music"], ["اشتراك شاهد", "shahid"], ["قسط حالا", "halan"],
  // Everyday words and sentences that name nothing: «وي», «شاهد», «سهولة» are brands only beside a cue («فاتورة وي»).
  ["شاهد", null], ["وي", null], ["هدفع حالا", null], ["بسهولة", null], ["سهولة", null], ["اتغديت برة", null], ["اشتراك", null],
];

/**
 * The reading before decision 0074 (decision 0065 alone): every word of a name or statement token found in the text,
 * one entry only. It is here to measure the change, not used by the app.
 */
function before(text: string): string | null {
  const found = entries.filter((entry) => [entry.name, entry.nameAr, ...(entry.matchTokens ?? [])].some((label) => nameIn(label, text)));
  return found.length === 1 ? found[0].slug : null;
}

const accuracy = (read: (text: string) => string | null) =>
  VARIANTS.filter(([text, slug]) => read(text) === slug).length / VARIANTS.length;

describe("one brand for every way a commitment is said", () => {
  it.each(VARIANTS)("%s → %s", (text, slug) => {
    expect(findBrand(index, text)?.slug ?? null).toBe(slug);
  });

  it("reads every spelling in the table, where the word-by-word reading missed most of the split ones", () => {
    const after = accuracy((text) => findBrand(index, text)?.slug ?? null);
    const old = accuracy(before);
    if (process.env.BRAND_NAMES_REPORT === "1") console.log(`brand names: before ${(old * 100).toFixed(0)}% after ${(after * 100).toFixed(0)}%`);
    expect(after).toBe(1);
    expect(old).toBeLessThan(after);
  });

  it("knows a ChatGPT payment and a Claude Code payment", () => {
    const chatgpt = entries.find((entry) => entry.slug === "chatgpt")!;
    const claude = entries.find((entry) => entry.slug === "claude")!;
    expect(namesBrand(chatgpt, "دفعت تشات جي بي تي ٢٠ دولار")).toBe(true);
    expect(namesBrand(claude, "اشتراك كلود كود")).toBe(true);
  });

  it("names an entry only of the kinds asked for", () => {
    expect(findBrand(index, "قسط فاليو", { kinds: ["service"] })).toBeNull();
    expect(findBrand(index, "قسط فاليو", { kinds: ["installment"] })?.slug).toBe("valu");
  });

  it("finds an alias the admin adds, with no change to the code", () => {
    const withAlias = buildBrandIndex([...entries.filter((entry) => entry.slug !== "netflix"),
      { ...entries.find((entry) => entry.slug === "netflix")!, aliases: ["نت فليكس العيلة"] }]);
    expect(findBrand(withAlias, "جددت نت فليكس العيله")?.slug).toBe("netflix");
  });

  it("gives the same keys as the phone's search (mobile/app/test/fixtures/name_keys.json)", () => {
    const fixture = JSON.parse(readFileSync("mobile/app/test/fixtures/name_keys.json", "utf8")) as { keys: Array<{ text: string; keys: string[] }> };
    for (const row of fixture.keys) {
      const words = foldName(row.text).split(" ").filter((word) => word && !GENERIC_NAME_WORDS.has(word));
      expect(nameKeys(words), row.text).toEqual(row.keys);
    }
  });
});
