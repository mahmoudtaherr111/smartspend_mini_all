/**
 * Checks literal setting defaults stated in system documentation (`docs/systems/*.md` and
 * `docs/ar/systems/*.md`) against `api/lib/system-settings-registry.ts` and
 * `contracts/plan-features.ts`.
 *
 * When a default changes in the registry, any page that still states the old value fails here
 * instead of staying silently out of date behind a stale verification stamp.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const REGISTRY_FILE = "api/lib/system-settings-registry.ts";
const PLAN_FEATURES_FILE = "contracts/plan-features.ts";
const DEFAULT_PLAN_IDS = ["free", "pro", "ultra"] as const;

export interface SettingDefaultClaim {
  doc: string;
  line: number;
  key: string;
  claimed: string;
  registryDefault: string;
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function propKeyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

function literalValue(expr: ts.Expression): string | null {
  const u = unwrapExpr(expr);
  if (u.kind === ts.SyntaxKind.TrueKeyword) return "true";
  if (u.kind === ts.SyntaxKind.FalseKeyword) return "false";
  if (ts.isStringLiteralLike(u) || ts.isNumericLiteral(u)) return u.text;
  if (
    ts.isPrefixUnaryExpression(u) &&
    u.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(u.operand)
  ) {
    return `-${u.operand.text}`;
  }
  return null;
}

/**
 * Extracts `PLAN_IDS`, `PLAN_FEATURE_DEFAULTS` (`feature_<feature>_<plan>`), and
 * `PLAN_NUMBER_DEFAULTS` (`<name>_<plan>`) from `contracts/plan-features.ts`.
 */
export function parsePlanFeatureDefaults(planFeaturesSource: string): {
  planIds: string[];
  defaults: Map<string, string>;
} {
  const defaults = new Map<string, string>();
  let planIds: string[] = [...DEFAULT_PLAN_IDS];

  const sourceFile = ts.createSourceFile(PLAN_FEATURES_FILE, planFeaturesSource, ts.ScriptTarget.Latest, true);

  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const name = node.name.text;
      const init = unwrapExpr(node.initializer);

      if (name === "PLAN_IDS" && ts.isArrayLiteralExpression(init)) {
        const extracted = init.elements
          .filter((el): el is ts.StringLiteralLike => ts.isStringLiteralLike(el))
          .map((el) => el.text);
        if (extracted.length > 0) planIds = extracted;
      } else if (
        (name === "PLAN_FEATURE_DEFAULTS" || name === "PLAN_NUMBER_DEFAULTS") &&
        ts.isObjectLiteralExpression(init)
      ) {
        const prefix = name === "PLAN_FEATURE_DEFAULTS" ? "feature_" : "";
        for (const outerProp of init.properties) {
          if (!ts.isPropertyAssignment(outerProp)) continue;
          const settingBase = propKeyName(outerProp.name);
          const perPlan = unwrapExpr(outerProp.initializer);
          if (!settingBase || !ts.isObjectLiteralExpression(perPlan)) continue;

          for (const planProp of perPlan.properties) {
            if (!ts.isPropertyAssignment(planProp)) continue;
            const plan = propKeyName(planProp.name);
            const value = literalValue(planProp.initializer);
            if (!plan || value === null) continue;
            defaults.set(`${prefix}${settingBase}_${plan}`, value);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return { planIds, defaults };
}

/**
 * Extracts `{ key, default }` entries from `api/lib/system-settings-registry.ts`, including
 * `PLAN_IDS.map(...)` definitions, env-fallback string defaults, and (when provided)
 * `contracts/plan-features.ts` plan feature and number defaults.
 */
export function parseRegistryDefaults(
  registrySource: string,
  planFeaturesSource?: string,
): Map<string, string> {
  const defaults = new Map<string, string>();
  let planIds: string[] = [...DEFAULT_PLAN_IDS];

  if (planFeaturesSource) {
    const parsedPlans = parsePlanFeatureDefaults(planFeaturesSource);
    planIds = parsedPlans.planIds;
    for (const [key, value] of parsedPlans.defaults) {
      defaults.set(key, value);
    }
  }

  const literalPattern = /\{\s*key:\s*"([a-z0-9_]+)",\s*default:\s*"([^"]*)"/g;
  for (const match of registrySource.matchAll(literalPattern)) {
    defaults.set(match[1], match[2]);
  }

  const fnFallbackPattern =
    /\{\s*key:\s*"([a-z0-9_]+)",\s*default:\s*\(\)\s*=>\s*[^,}]+?\|\|\s*"([^"]*)"/g;
  for (const match of registrySource.matchAll(fnFallbackPattern)) {
    defaults.set(match[1], match[2]);
  }

  const planMapPattern =
    /PLAN_IDS\.map\(\s*\(?([A-Za-z_$][\w$]*)\)?\s*=>\s*\(\s*\{\s*key:\s*`([^`]*)`,\s*default:\s*"([^"]*)"/g;
  for (const match of registrySource.matchAll(planMapPattern)) {
    const [, param, keyTemplate, defaultVal] = match;
    const placeholder = `\${${param}}`;
    if (!keyTemplate.includes(placeholder)) continue;
    for (const plan of planIds) {
      defaults.set(keyTemplate.split(placeholder).join(plan), defaultVal);
    }
  }

  return defaults;
}

function normalizeClaim(raw: string): string {
  const trimmed = raw.trim().replace(/^["'`]|["'`]$/g, "");
  if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(trimmed)) {
    return trimmed.replace(/,/g, "");
  }
  return trimmed;
}

function valuesMatch(claimed: string, registryDefault: string): boolean {
  const left = normalizeClaim(claimed);
  const right = normalizeClaim(registryDefault);
  if (left === right) return true;
  if (/^-?\d+(?:\.\d+)?$/.test(left) && /^-?\d+(?:\.\d+)?$/.test(right)) {
    return Number(left) === Number(right);
  }
  return false;
}

const VALUE_TOKEN =
  "(`[^`]+`|\"[^\"]+\"|true|false|-?\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|-?\\d+(?:\\.\\d+)?)";
const AR_DEFAULT_ADVERB = "(?:افتراضيًا|افتراضياً|افتراضيا)";
const AR_DEFAULT_LABEL = `(?:(?:الوضع\\s+)?الافتراضي(?:\\s+هو|\\s*[:=])?|${AR_DEFAULT_ADVERB}(?:\\s*[:=])?)`;
const END_BOUNDARY = "(?=[\\s),.;:،]|$)";

const RE_EN_EXPLICIT_DIRECT = new RegExp(
  `^\\s*(?:[,:(]\\s*|\\s+)default(?:s\\s+to\\s+|\\s+is\\s+|\\s*[:=]\\s*|\\s+)${VALUE_TOKEN}${END_BOUNDARY}`,
  "i",
);
const RE_EN_EXPLICIT_MID = new RegExp(
  `^[^.;:\\n]{1,40}?\\(\\s*default(?:\\s+is\\s+|\\s*[:=]\\s*|\\s+)${VALUE_TOKEN}${END_BOUNDARY}`,
  "i",
);
const RE_EN_BY_DEFAULT_DIRECT = new RegExp(
  `^\\s*(?:[,:(]\\s*|\\s+)${VALUE_TOKEN}(?:\\s+[A-Za-z%]+)?\\s+by\\s+default\\b`,
  "i",
);
const RE_EN_BY_DEFAULT_MID = new RegExp(
  `^[^.;:\\n]{1,40}?(?:,\\s+|\\(\\s*)${VALUE_TOKEN}(?:\\s+[A-Za-z%]+)?\\s+by\\s+default\\b`,
  "i",
);
const RE_AR_PREFIX_DIRECT = new RegExp(
  `^\\s*(?:[,:(،]\\s*|\\s+)${AR_DEFAULT_LABEL}\\s*${VALUE_TOKEN}${END_BOUNDARY}`,
  "i",
);
const RE_AR_PREFIX_MID = new RegExp(
  `^[^.;:،\\n]{1,40}?\\(\\s*${AR_DEFAULT_LABEL}\\s*${VALUE_TOKEN}${END_BOUNDARY}`,
  "i",
);
const RE_AR_SUFFIX_DIRECT = new RegExp(
  `^\\s*(?:[,:(،]\\s*|\\s+)${VALUE_TOKEN}(?:\\s+[\\u0600-\\u06FF%A-Za-z.]+)?\\s+${AR_DEFAULT_ADVERB}${END_BOUNDARY}`,
  "i",
);
const RE_AR_SUFFIX_MID = new RegExp(
  `^[^.;:،\\n]{1,40}?(?:[،,]\\s+|\\(\\s*)${VALUE_TOKEN}(?:\\s+[\\u0600-\\u06FF%A-Za-z.]+)?\\s+${AR_DEFAULT_ADVERB}${END_BOUNDARY}`,
  "i",
);

const ASSIGNMENT_PREFIX_RE = new RegExp(
  `(?:\\bdefault(?:s\\s+to|\\s+is|\\s*[:=])?|${AR_DEFAULT_LABEL})\\s*$`,
  "i",
);
const ASSIGNMENT_SUFFIX_RE = new RegExp(
  `^\\s*(?:\\(\\s*(?:(?:by\\s+)?default|${AR_DEFAULT_ADVERB})\\s*\\)|,?\\s*by\\s+default\\b|،?\\s*${AR_DEFAULT_ADVERB}${END_BOUNDARY})`,
  "i",
);

const ASSIGNMENT_PATTERNS: readonly RegExp[] = [
  // `` `key=val` ``
  /`([a-z][a-z0-9_]+)\s*=\s*([^`\s]+)`/gi,
  // `` `key` = `val` `` or `` `key` = val ``
  new RegExp("`([a-z][a-z0-9_]+)`\\s*=\\s*" + VALUE_TOKEN, "gi"),
  // bare `key=val` (not inside backticks)
  /(?<!`)\b([a-z][a-z0-9_]+)\s*=\s*(true|false|-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?|[a-z][a-z0-9_.-]*)(?=[\s),.;:،]|$)/gi,
];

/**
 * Finds explicit default claims on lines that mention a registry setting key in backticks or
 * directly modified `key=value` assignments. Focuses on high-signal phrasing so prose descriptions
 * mentioning non-default values are not flagged falsely.
 */
export function findSettingDefaultMismatches(
  doc: string,
  markdown: string,
  registryDefaults: Map<string, string>,
): SettingDefaultClaim[] {
  const mismatches: SettingDefaultClaim[] = [];
  const seen = new Set<string>();
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");

  const check = (lineNo: number, key: string, claimed: string) => {
    const registryDefault = registryDefaults.get(key);
    if (registryDefault === undefined) return;
    const normalized = normalizeClaim(claimed);
    if (!valuesMatch(normalized, registryDefault)) {
      const dedupeKey = `${lineNo}:${key}:${normalized}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      mismatches.push({ doc, line: lineNo, key, claimed: normalized, registryDefault });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;

    // Pattern 1: `` `key` `` (on unless set to `false` | off unless set to `true`)
    for (const m of line.matchAll(
      /`([a-z][a-z0-9_]+)`\s*\((?:default:\s*)?(on|off)\s+unless\s+set\s+to\s+`(true|false)`/gi,
    )) {
      const key = m[1];
      if (!registryDefaults.has(key)) continue;
      check(lineNo, key, m[2].toLowerCase() === "on" ? "true" : "false");
    }

    // Pattern 2: `` `key` `` followed closely by explicit default phrasing in English or Arabic
    const keyMatches = [...line.matchAll(/`([a-z][a-z0-9_]+)`/g)];
    for (const km of keyMatches) {
      const key = km[1];
      if (!registryDefaults.has(key)) continue;
      const start = (km.index ?? 0) + km[0].length;
      // Scope strictly up to the next backticked registry key, leaving non-key backticked values
      // like `true`, `false`, `minimal`, `low`, `text`, or `reaction` intact.
      const tailRaw = line.slice(start, start + 120);
      let tail = tailRaw;
      for (const m of tailRaw.matchAll(/`([a-z][a-z0-9_]+)`/g)) {
        if (registryDefaults.has(m[1])) {
          tail = tailRaw.slice(0, m.index ?? 0);
          break;
        }
      }

      // 2a: `, default 1,000` / `(default 50)` / `defaults to `false`` / mid-phrase `(default <val>)`
      const explicitDefault = RE_EN_EXPLICIT_DIRECT.exec(tail) ?? RE_EN_EXPLICIT_MID.exec(tail);
      if (explicitDefault) {
        check(lineNo, key, explicitDefault[1]);
        continue;
      }

      // 2b: `, 24 by default` / `(24 by default)` / `true by default` / mid-phrase `, <val> by default`
      const byDefault = RE_EN_BY_DEFAULT_DIRECT.exec(tail) ?? RE_EN_BY_DEFAULT_MID.exec(tail);
      if (byDefault) {
        check(lineNo, key, byDefault[1]);
        continue;
      }

      // 2c: Arabic prefix (`الافتراضي: 1,000`, `الافتراضي هو `false``, `افتراضيًا true`)
      // and suffix (`24 افتراضيًا`, `1,000 افتراضياً`, `` `false` افتراضيًا ``)
      const arDefault =
        RE_AR_PREFIX_DIRECT.exec(tail) ??
        RE_AR_PREFIX_MID.exec(tail) ??
        RE_AR_SUFFIX_DIRECT.exec(tail) ??
        RE_AR_SUFFIX_MID.exec(tail);
      if (arDefault) {
        check(lineNo, key, arDefault[1]);
        continue;
      }
    }

    // Pattern 3: `key=val` / `` `key=val` `` / `` `key` = `val` `` immediately modified by default/افتراض
    for (const pattern of ASSIGNMENT_PATTERNS) {
      pattern.lastIndex = 0;
      for (const m of line.matchAll(pattern)) {
        const key = m[1];
        if (!registryDefaults.has(key)) continue;
        const matchStart = m.index ?? 0;
        const matchEnd = matchStart + m[0].length;
        const before = line.slice(Math.max(0, matchStart - 40), matchStart);
        const after = line.slice(matchEnd, matchEnd + 40);
        if (ASSIGNMENT_PREFIX_RE.test(before) || ASSIGNMENT_SUFFIX_RE.test(after)) {
          check(lineNo, key, m[2]);
        }
      }
    }
  }

  return mismatches;
}

/** Checks every system doc file in `docs/systems/` and `docs/ar/systems/` against the settings registry. */
export function checkSettingDefaults(root: string): string[] {
  const registryPath = path.join(root, REGISTRY_FILE);
  if (!fs.existsSync(registryPath)) return [];
  const planFeaturesPath = path.join(root, PLAN_FEATURES_FILE);
  const planFeaturesSource = fs.existsSync(planFeaturesPath)
    ? fs.readFileSync(planFeaturesPath, "utf8")
    : undefined;
  const registryDefaults = parseRegistryDefaults(
    fs.readFileSync(registryPath, "utf8"),
    planFeaturesSource,
  );
  if (registryDefaults.size === 0) return [];

  const violations: string[] = [];
  for (const folder of ["docs/systems", "docs/ar/systems"]) {
    const dir = path.join(root, folder);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "README.md").sort()) {
      const doc = `${folder}/${name}`;
      const text = fs.readFileSync(path.join(root, doc), "utf8");
      for (const mismatch of findSettingDefaultMismatches(doc, text, registryDefaults)) {
        violations.push(
          `${mismatch.doc}:${mismatch.line}: \`${mismatch.key}\` states default "${mismatch.claimed}", registry has "${mismatch.registryDefault}"`,
        );
      }
    }
  }
  return violations;
}
