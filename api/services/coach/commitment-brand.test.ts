import { describe, expect, it } from "vitest";
import type { CaptureCatalog, CatalogSubscription } from "../../lib/capture/catalog";
import { SEED_SUBSCRIPTIONS } from "../../lib/capture/seed-subscriptions";
import { brandedTitle, commitmentBrandIn } from "./commitment-brand";

const catalog: CaptureCatalog = {
  version: "test",
  sources: [],
  subscriptions: SEED_SUBSCRIPTIONS.map((seed, index): CatalogSubscription => ({
    id: index + 1, slug: seed.slug, name: seed.name, nameAr: seed.nameAr, kind: seed.kind ?? "service", matchTokens: seed.matchTokens,
    aliases: seed.aliases ?? [], categoryId: seed.categoryId, subCategoryId: seed.subCategoryId, cycle: seed.cycle,
    brandColor: null, logoUrl: null, appPackage: null, website: null, msStoreId: null, status: "active", origin: "seed", adminEditedAt: null,
  })),
};

describe("the catalog entry a commitment names (decision 0074)", () => {
  it.each([
    ["subscription", "اشتراك تشات جي بي تي", "chatgpt"], ["subscription", "كلود كود", "claude"], ["subscription", "شاهد", "shahid"],
    ["subscription", "نتفلكس", "netflix"], ["bill", "فاتورة وي", "we"], ["bill", "فودافون", "vodafone_eg"],
    ["installment", "قسط فاليو", "valu"], ["installment", "حالا", "halan"], ["other", "اوفيس", "microsoft_365"],
  ])("a %s called «%s» is %s", (kind, title, slug) => {
    expect(commitmentBrandIn(catalog, kind, title)?.slug).toBe(slug);
  });

  it("links no brand to a kind no catalog entry can be: a debt to «كريم», rent, a salary", () => {
    expect(commitmentBrandIn(catalog, "debt", "كريم")).toBeNull();
    expect(commitmentBrandIn(catalog, "rent", "شقة وي")).toBeNull();
    expect(commitmentBrandIn(catalog, "salary", "اتصالات")).toBeNull();
  });

  it("keeps kinds apart: a subscription named «فاليو» is not the installment company", () => {
    expect(commitmentBrandIn(catalog, "subscription", "فاليو")).toBeNull();
  });

  it("reads the company the person named before the title", () => {
    expect(commitmentBrandIn(catalog, "installment", "قسط التلاجة", "فاليو")?.slug).toBe("valu");
    expect(commitmentBrandIn(catalog, "installment", "قسط التلاجة")).toBeNull();
  });

  it("saves a subscription said by its name alone under the catalog's name, and keeps any other words", () => {
    const named = commitmentBrandIn(catalog, "subscription", "اشتراك تشات جي بي تي");
    expect(brandedTitle("subscription", "اشتراك تشات جي بي تي", named)).toBe("ChatGPT");
    const owned = commitmentBrandIn(catalog, "subscription", "نتفليكس بتاع احمد");
    expect(owned?.slug).toBe("netflix");
    expect(brandedTitle("subscription", "نتفليكس بتاع احمد", owned)).toBe("نتفليكس بتاع احمد");
    expect(brandedTitle("installment", "قسط فاليو", commitmentBrandIn(catalog, "installment", "قسط فاليو"))).toBe("قسط فاليو");
  });
});
