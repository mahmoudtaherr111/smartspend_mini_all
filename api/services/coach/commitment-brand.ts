/**
 * The catalog entry a commitment is to, from the words it was named with (decision 0074): «اشتراك شات جي بي تي» is the
 * catalog's ChatGPT, with its logo, colour and filing, whether it came from the call, the chat or a typed title. The
 * commitment form links a brand the person picks; this links one they only named.
 *
 * Only kinds that a catalog entry can be are looked up (a subscription is a service or a club, a bill a phone line or
 * an insurer, an installment an installment company), so a debt to «كريم» never becomes Careem Plus, and a name that
 * fits two entries equally links none: a commitment without a logo is better than one with the wrong logo.
 */
import { catalogBrandIn, getCaptureCatalog, type CaptureCatalog } from "../../lib/capture/catalog";
import type { BrandMatch } from "../../lib/names/brand-names";

/** The catalog kinds each commitment kind may be (`subscription_catalog.kind`); a kind not listed links no brand. */
const BRAND_KINDS: Readonly<Record<string, readonly string[]>> = {
  subscription: ["service", "club"],
  bill: ["telecom", "insurance"],
  installment: ["installment"],
  loan: ["installment"],
  card: ["installment"],
  other: ["service", "club", "telecom", "installment", "insurance"],
};

/** The entry the title (or the company the person named) points at, for a kind that can have one; null otherwise. */
export function commitmentBrandIn(
  catalog: CaptureCatalog,
  kind: string,
  title: string | null | undefined,
  provider?: string | null,
): BrandMatch | null {
  const kinds = BRAND_KINDS[kind];
  if (!kinds) return null;
  // The title names the commitment, so a service that is also an everyday word («شاهد») may stand alone in it.
  for (const text of [provider, title]) {
    if (!text?.trim()) continue;
    const match = catalogBrandIn(catalog, text, { kinds, cued: true });
    if (match) return match;
  }
  return null;
}

/** `commitmentBrandIn` over the current catalog; a catalog that cannot be read links nothing and never fails a save. */
export async function commitmentBrand(kind: string, title: string | null | undefined, provider?: string | null): Promise<BrandMatch | null> {
  if (!BRAND_KINDS[kind]) return null;
  const catalog = await getCaptureCatalog().catch(() => null);
  return catalog ? commitmentBrandIn(catalog, kind, title, provider) : null;
}

/**
 * The title a spoken or chatted subscription is saved under: the catalog's own name when the words were only the
 * name and generic words («اشتراك تشات جي بي تي» is saved as "ChatGPT", as the form saves a picked logo); otherwise
 * the words as said («ChatGPT بتاع أحمد» keeps its owner).
 */
export function brandedTitle(kind: string, title: string, brand: BrandMatch | null): string {
  return brand && kind === "subscription" && brand.whole ? brand.entry.name : title;
}
