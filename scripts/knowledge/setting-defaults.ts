/**
 * Checks literal setting defaults stated in system documentation (`docs/systems/*.md` and
 * `docs/ar/systems/*.md`) against `api/lib/system-settings-registry.ts`.
 *
 * When a default changes in the registry, any page that still states the old value fails here
 * instead of staying silently out of date behind a stale verification stamp.
 */
import fs from "node:fs";
import path from "node:path";

const REGISTRY_FILE = "api/lib/system-settings-registry.ts";

export interface SettingDefaultClaim {
  doc: string;
  line: number;
  key: string;
  claimed: string;
  registryDefault: string;
}

/** Extracts `{ key, default }` entries from `api/lib/system-settings-registry.ts`. */
export function parseRegistryDefaults(registrySource: string): Map<string, string> {
  const defaults = new Map<string, string>();
  const pattern = /\{\s*key:\s*"([a-z0-9_]+)",\s*default:\s*"([^"]*)"/g;
  for (const match of registrySource.matchAll(pattern)) {
    defaults.set(match[1], match[2]);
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

/**
 * Finds explicit default claims on lines that mention a registry setting key in backticks.
 * Focuses on high-signal phrasing so prose descriptions mentioning non-default values are not
 * flagged falsely.
 */
export function findSettingDefaultMismatches(
  doc: string,
  markdown: string,
  registryDefaults: Map<string, string>,
): SettingDefaultClaim[] {
  const mismatches: SettingDefaultClaim[] = [];
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");

  const check = (lineNo: number, key: string, claimed: string) => {
    const registryDefault = registryDefaults.get(key);
    if (registryDefault === undefined) return;
    if (!valuesMatch(claimed, registryDefault)) {
      mismatches.push({ doc, line: lineNo, key, claimed: normalizeClaim(claimed), registryDefault });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;

    // Pattern 1: `` `key` `` (on unless set to `false` | off unless set to `true`)
    for (const m of line.matchAll(/`([a-z][a-z0-9_]+)`\s*\((?:default:\s*)?(on|off)\s+unless\s+set\s+to\s+`(true|false)`/gi)) {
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
      // Scope strictly up to the next backticked registry key or sentence end (period + space / semicolon).
      const tailRaw = line.slice(start, start + 100);
      const nextKey = tailRaw.search(/`[a-z][a-z0-9_]+`/);
      const tail = nextKey >= 0 ? tailRaw.slice(0, nextKey) : tailRaw;

      // 2a: `, default 1,000` / `(default 50)` / `defaults to true` / `default is false` / `default `gemini-4-live``
      const explicitDefault =
        /^\s*(?:[,:(]\s*|\s+)(?:default(?:s\s+to|\s+is|\s*[:=])?)\s+(`[^`]+`|"[^"]+"|true|false|-?\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)(?=[\s),.;:،]|$)/i.exec(
          tail,
        );
      if (explicitDefault) {
        check(lineNo, key, explicitDefault[1]);
        continue;
      }

      // 2b: `, 24 by default` / `, 80 by default` / `, 0.1 by default` / `(24 by default)` / `true by default`
      const byDefault =
        /^\s*(?:[,:(]\s*|\s+)(`[^`]+`|"[^"]+"|true|false|-?\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s+[A-Za-z%]+)?\s+by\s+default\b/i.exec(
          tail,
        );
      if (byDefault) {
        check(lineNo, key, byDefault[1]);
        continue;
      }

      // 2c: Arabic: `افتراضيًا true` / `الافتراضي `false`` / `24 افتراضيًا`
      const arDefault =
        /^\s*(?:[,:(،]\s*|\s+)(?:الافتراضي|افتراضياً|افتراضيًا|الوضع\s+الافتراضي(?:\s+هو)?)\s+(`[^`]+`|"[^"]+"|true|false|-?\d+(?:\.\d+)?)/i.exec(
          tail,
        );
      if (arDefault) {
        check(lineNo, key, arDefault[1]);
        continue;
      }

      // 2d: Explicit assignment with default context on the same line: `` `understanding_auto_save=true` `` is
      // handled below; here catch `` `key` `` = `false` when "default" appears in the line.
      if (/\b(?:default|defaults)\b|افتراض/i.test(line)) {
        const eqMatch = /^\s*=\s*(`[^`]+`|"[^"]+"|true|false|-?\d+(?:\.\d+)?)/i.exec(tail);
        if (eqMatch) {
          check(lineNo, key, eqMatch[1]);
        }
      }
    }

    // Pattern 3: `key=true` / `key=false` inside a sentence mentioning "default"
    if (/\b(?:default|defaults)\b|افتراض/i.test(line)) {
      for (const m of line.matchAll(/\b([a-z][a-z0-9_]+)\s*=\s*(true|false|-?\d+(?:\.\d+)?)\b/gi)) {
        const key = m[1];
        if (!registryDefaults.has(key)) continue;
        check(lineNo, key, m[2]);
      }
    }
  }

  return mismatches;
}

/** Checks every system doc file in `docs/systems/` and `docs/ar/systems/` against `api/lib/system-settings-registry.ts`. */
export function checkSettingDefaults(root: string): string[] {
  const registryPath = path.join(root, REGISTRY_FILE);
  if (!fs.existsSync(registryPath)) return [];
  const registryDefaults = parseRegistryDefaults(fs.readFileSync(registryPath, "utf8"));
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
