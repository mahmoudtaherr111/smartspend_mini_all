export const SITE_GUIDE_EMBEDDING_DIMENSIONS = 256 as const;

const ARABIC_NORMALIZE_MAP: Record<string, string> = {
  أ: "ا",
  إ: "ا",
  آ: "ا",
  ٱ: "ا",
  ؤ: "و",
  ئ: "ي",
  ى: "ي",
  ة: "ه",
};

export function normalizeSiteGuideText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[أإآٱؤئىة]/g, (char) => ARABIC_NORMALIZE_MAP[char] ?? char)
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Function words & generic Arabic question stems that appear in every guide entry and cause false positives. */
const STOP_WORDS = new Set([
  "في", "من", "علي", "عن", "الي", "مع", "لو", "بس", "او", "ان", "انه", "انها", "انا", "انت", "هو", "هي", "هم",
  "ده", "دي", "دول", "اللي", "عشان", "علشان", "ازاي", "كيف", "ايه", "فين", "ليه", "امتي", "متي", "هل", "كام",
  "ممكن", "عايز", "عاوز", "عايزه", "عاوزه", "محتاج", "محتاجه", "اقدر", "ينفع", "اعمل", "اعمله", "اعملها",
  "تعمل", "تعملي", "نعمل", "طريقه", "خطوات", "عندي", "بتاع", "بتاعي", "بتاعت", "جوه", "بره", "تحت", "فوق",
  "تطبيق", "التطبيق", "برنامج", "البرنامج", "app", "application",
  "how", "to", "can", "the", "in", "on", "for", "of", "do", "make", "get",
]);

export function siteGuideTokens(value: string): string[] {
  const tokens = normalizeSiteGuideText(value)
    .split(" ")
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));

  const variants = new Set<string>();
  for (const token of tokens) {
    variants.add(token);
    if (token.startsWith("ال") && token.length > 4) {
      const bare = token.slice(2);
      if (!STOP_WORDS.has(bare)) variants.add(bare);
    }
    if (token.startsWith("ا") && token.length > 4) {
      const bare = token.slice(1);
      if (!STOP_WORDS.has(bare)) variants.add(bare);
    }
    if (token.endsWith("ي") && token.length > 4) {
      const bare = token.slice(0, -1);
      if (!STOP_WORDS.has(bare)) variants.add(bare);
    }
    if (token.startsWith("بال") && token.length > 5) {
      const bare = token.slice(3);
      if (!STOP_WORDS.has(bare)) variants.add(bare);
    }
    if (token.startsWith("ب") && token.length > 4) {
      const bare = token.slice(1);
      if (!STOP_WORDS.has(bare)) variants.add(bare);
    }
  }

  return [...variants];
}

function hashToken(token: string): number {
  let hash = 2166136261;
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function buildSiteGuideEmbedding(text: string): number[] {
  const vector = Array.from({ length: SITE_GUIDE_EMBEDDING_DIMENSIONS }, () => 0);
  for (const token of siteGuideTokens(text)) {
    const hash = hashToken(token);
    const index = hash % SITE_GUIDE_EMBEDDING_DIMENSIONS;
    vector[index] += hash % 2 === 0 ? 1 : -1;
  }

  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => Number((value / norm).toFixed(6)));
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const length = Math.min(a.length, b.length);
  let dot = 0;
  for (let index = 0; index < length; index += 1) {
    dot += a[index] * b[index];
  }
  return dot;
}
