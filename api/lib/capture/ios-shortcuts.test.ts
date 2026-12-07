import { describe, expect, it } from "vitest";
import { DEFAULT_IOS_SHORTCUTS, parseIosShortcuts } from "./ios-shortcuts";

describe("the ready-made iPhone shortcuts the admin publishes", () => {
  it("falls back to the four words with no links when nothing or something broken is saved", () => {
    for (const raw of [undefined, "", "not json", "{}", "[]", "[1, null]"]) expect(parseIosShortcuts(raw)).toEqual(DEFAULT_IOS_SHORTCUTS);
  });

  it("keeps an iCloud link and drops any other address", () => {
    const list = parseIosShortcuts(JSON.stringify([
      { word: "جم", url: "https://www.icloud.com/shortcuts/0123456789abcdef0123456789abcdef", version: 2, common: true, sources: ["cib", "BAD SLUG"] },
      { word: "EGP", url: "https://evil.example/shortcuts/0123456789abcdef", version: 0 },
      { word: "egp", url: null },
      { word: "  " },
    ]));
    expect(list).toEqual([
      { word: "جم", url: "https://www.icloud.com/shortcuts/0123456789abcdef0123456789abcdef", version: 2, common: true, sources: ["cib"] },
      { word: "EGP", url: null, version: 1, common: false, sources: [] },
    ]);
  });
});
