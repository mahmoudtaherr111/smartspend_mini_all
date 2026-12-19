import { describe, expect, it } from "vitest";
import { nameIn, nameKey, nameSaidInOtherScript, ordinaryWord, personNameKey, sameName } from "./name-key";

describe("one key for a name, whatever script and spelling", () => {
  it.each([
    ["شاهد", "shahid"], ["شاهيد", "shahed"], ["شاااهد", "SHAHID"], ["نتفليكس", "netflix"], ["نتفلكس", "Netflix.com"],
    ["netflx", "نتفليكس"], ["انغامي", "Anghami"], ["أنغامي", "anghami"], ["سبوتيفاي", "spotify"], ["يانجو", "yango"],
    ["فودافون", "vodafone"], ["اورانج", "orange"], ["فاليو", "valu"], ["كونتكت", "contact"],
  ])("%s is %s", (a, b) => {
    expect(sameName(a, b.split(".")[0])).toBe(true);
  });

  it("keeps different names apart", () => {
    expect(sameName("شاهد", "شاهدت")).toBe(false);
    expect(sameName("نتفليكس", "سبوتيفاي")).toBe(false);
    expect(sameName("we", "web")).toBe(false);
    expect(sameName("osn", "orange")).toBe(false);
  });

  it("reads a name inside a sentence, fused prefixes and elongation included", () => {
    expect(nameIn("شاهد", "اشتراك شاااهد اتدفع")).toBe(true);
    expect(nameIn("Shahid", "جددت لشاهد")).toBe(true);
    expect(nameIn("YouTube Premium", "دفعت يوتيوب بريميوم")).toBe(true);
    expect(nameIn("YouTube Premium", "دفعت يوتيوب")).toBe(false);
    expect(nameKey("شاااهد")).toBe("shhd");
  });

  it("knows which names are also everyday words in Arabic", () => {
    expect(ordinaryWord("شاهد")).toBe(true);
    expect(ordinaryWord("كريم")).toBe(true);
    expect(ordinaryWord("SHAHID")).toBe(false);
    expect(ordinaryWord("نتفليكس")).toBe(false);
  });
});

describe("a person's name across scripts", () => {
  it("reads Franco digits as their sounds, for people only", () => {
    expect(personNameKey("a7med")).toBe(nameKey("أحمد"));
    expect(personNameKey("mo7amed")).toBe(nameKey("محمد"));
    expect(personNameKey("3ali")).toBe(nameKey("علي"));
    expect(nameKey("ps5")).toBe("bs5");
  });
  it("finds a name the model wrote in the other script among the words the user typed", () => {
    expect(nameSaidInOtherScript("طه", "salaft ta7a 200")).toBe(true);
    expect(nameSaidInOtherScript("Ahmed", "سلفت أحمد 500")).toBe(true);
    expect(nameSaidInOtherScript("يوسف", "salaft ta7a 200")).toBe(false);
    // The same script is no transliteration: «حامد» is not «أحمد» written another way.
    expect(nameSaidInOtherScript("حامد", "سلفت أحمد 500")).toBe(false);
  });
});
