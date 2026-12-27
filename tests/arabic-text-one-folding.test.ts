/**
 * One Arabic folding function for the server, the console and the Flutter app (decision 0103).
 *
 * Holds `contracts/arabic-text.ts` to the shared fixture `mobile/app/test/fixtures/name_keys.json`, checks that
 * `contactAsked` matches whole names and never a shorter name inside a longer one, and rejects new hand-written
 * `[أإآ]` or Arabic-digit folding copies outside `contracts/arabic-text.ts` and `mobile/app/lib/src/core/arabic_text.dart`.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { foldArabic, foldArabicLetters, foldWords, westernDigits } from "../contracts/arabic-text";
import { contactAsked, contactKey, pickContact } from "../api/lib/names/contact-name";
import { personResolver } from "../api/lib/understanding/reading-context";

const ROOT = process.cwd();

function walk(dir: string, exts: string[], out: string[] = []): string[] {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return out;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", ".git", "dist", "build", ".dart_tool", "generated", "l10n"].includes(entry.name)) continue;
      walk(rel, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(rel);
    }
  }
  return out;
}

/**
 * Full-file (multiline-aware) patterns for hand-written Arabic letter or digit folding outside the canonical module:
 * - `.replace(...)` / `.replaceAll(...)` folding alef forms to «ا»
 * - standalone `.replace(...)` / `.replaceAll(...)` folding «ة» to «ه» or «ى» to «ي»
 * - character-map tables like `{ "أ": "ا" }`, `'أ': 'ا'`, `["أ", "ا"]`, `'ة': 'ه'`, `'ى': 'ي'`, `'٠': '0'`
 * - `.replace(...)` / `.replaceAllMapped(...)` converting Arabic-Indic or Persian digits to Western digits
 */
const OWN_ALEF_FOLD =
  /\.replace(?:All)?\(\s*(?:RegExp\(\s*r?["'][^"']*[\u0623\u0625\u0622][^"']*["'][^)]*\)|\/[^/\n]*[\u0623\u0625\u0622][^/\n]*\/[a-z]*)\s*,\s*["']\u0627["']\s*\)/s;
const OWN_TA_FOLD =
  /\.replace(?:All)?\(\s*(?:RegExp\(\s*r?["'][^"']*\u0629[^"']*["'][^)]*\)|\/[^/\n]*\u0629[^/\n]*\/[a-z]*|["']\u0629["'])\s*,\s*["']\u0647["']\s*\)/s;
const OWN_YA_FOLD =
  /\.replace(?:All)?\(\s*(?:RegExp\(\s*r?["'][^"']*\u0649[^"']*["'][^)]*\)|\/[^/\n]*\u0649[^/\n]*\/[a-z]*|["']\u0649["'])\s*,\s*["']\u064A["']\s*\)/s;
const OWN_CHAR_MAP_FOLD =
  /(?:["'][\u0623\u0625\u0622\u0671]["']\s*[:,]\s*["']\u0627["']|["']\u0629["']\s*[:,]\s*["']\u0647["']|["']\u0649["']\s*[:,]\s*["']\u064A["']|["'][\u0660\u06F0]["']\s*[:,]\s*["']0["'])/;
const OWN_DIGIT_FOLD =
  /\.replace(?:All|AllMapped)?\(\s*(?:RegExp\(\s*r?["'][^"']*[\u0660-\u0669\u06F0-\u06F9][^"']*["'][^)]*\)|\/[^/\n]*[\u0660-\u0669\u06F0-\u06F9][^/\n]*\/[a-z]*)\s*,([^;]{0,160})/g;

function findFoldingViolations(file: string, text: string, language: "ts" | "dart"): string[] {
  const violations: string[] = [];
  if (OWN_ALEF_FOLD.test(text)) violations.push(`${file}: own alef folding`);
  if (OWN_TA_FOLD.test(text)) violations.push(`${file}: own ta-marbuta folding`);
  if (OWN_YA_FOLD.test(text)) violations.push(`${file}: own alef-maqsura folding`);
  if (OWN_CHAR_MAP_FOLD.test(text)) violations.push(`${file}: own Arabic character-map folding`);
  if (language === "dart" && /\b0x0660\b|\b0x06F0\b/i.test(text)) {
    violations.push(`${file}: own digit folding`);
  }
  for (const match of text.matchAll(OWN_DIGIT_FOLD)) {
    const replacement = match[1] ?? "";
    if (
      /0x0660|0660|0x06F0|06F0|0x30|fromCharCode|charCodeAt|codeUnitAt|Number\(|parseInt|digits\[|=>/i.test(replacement)
    ) {
      violations.push(`${file}: own digit folding`);
      break;
    }
  }
  return violations;
}

describe("one Arabic folding across the server, console and phone", () => {
  it("matches every folding case in mobile/app/test/fixtures/name_keys.json", () => {
    const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "mobile/app/test/fixtures/name_keys.json"), "utf8")) as {
      fold: Array<{ text: string; arabic: string; words: string; keepAlefMaqsura?: string }>;
    };
    expect(fixture.fold.length).toBeGreaterThan(0);
    for (const row of fixture.fold) {
      expect(foldArabic(row.text), `foldArabic(${row.text})`).toBe(row.arabic);
      expect(foldWords(row.text), `foldWords(${row.text})`).toBe(row.words);
      if (row.keepAlefMaqsura !== undefined) {
        expect(foldArabicLetters(row.text, { keepAlefMaqsura: true }), `keepAlefMaqsura(${row.text})`).toBe(row.keepAlefMaqsura);
      }
    }
    expect(westernDigits("٠١٢٣٤٥٦٧٨٩ ۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789 0123456789");
  });

  it("catches multiline replaces, character-map folding and standalone ة/ى folding", () => {
    expect(findFoldingViolations("x.ts", 's.replace(\n  /[أإآ]/g,\n  "ا"\n)', "ts")).toContain("x.ts: own alef folding");
    expect(findFoldingViolations("x.ts", 'const map = { "أ": "ا" };', "ts")).toContain("x.ts: own Arabic character-map folding");
    expect(findFoldingViolations("x.dart", "const map = {'أ': 'ا'};", "dart")).toContain("x.dart: own Arabic character-map folding");
    expect(findFoldingViolations("x.ts", 's.replace(\n  /ة/g,\n  "ه"\n)', "ts")).toContain("x.ts: own ta-marbuta folding");
    expect(findFoldingViolations("x.dart", "s.replaceAll(\n  'ى',\n  'ي'\n)", "dart")).toContain("x.dart: own alef-maqsura folding");
    expect(
      findFoldingViolations("x.ts", "s.replace(\n  /[٠-٩]/g,\n  (d) => String(d.charCodeAt(0) - 0x0660)\n)", "ts"),
    ).toContain("x.ts: own digit folding");
  });

  it("rejects hand-written Arabic letter or digit folding outside contracts/arabic-text.ts", () => {
    const files = ["api", "contracts", "admin/src"]
      .flatMap((dir) => walk(dir, [".ts", ".tsx"]))
      .filter((file) => file !== "contracts/arabic-text.ts" && !/\.test\.tsx?$/.test(file));
    const violations = files.flatMap((file) =>
      findFoldingViolations(file, fs.readFileSync(path.join(ROOT, file), "utf8"), "ts"),
    );
    expect(violations).toEqual([]);
  });

  it("rejects hand-written Arabic letter or digit folding outside mobile/app/lib/src/core/arabic_text.dart", () => {
    const files = walk("mobile/app/lib", [".dart"])
      .filter((file) => file !== "mobile/app/lib/src/core/arabic_text.dart");
    const violations = files.flatMap((file) =>
      findFoldingViolations(file, fs.readFileSync(path.join(ROOT, file), "utf8"), "dart"),
    );
    expect(violations).toEqual([]);
  });

  it("matches contacts by whole folded name and never returns a shorter contact for a longer name", () => {
    const contacts = [
      { id: 1, name: "علي", transactionCount: 5 },
      { id: 2, name: "منى", transactionCount: 3 },
      { id: 3, name: "مؤمن", transactionCount: 2 },
      { id: 4, name: "وائل", transactionCount: 2 },
      { id: 5, name: "فؤاد", transactionCount: 2 },
      { id: 6, name: "كريم حسن", transactionCount: 1 },
    ];
    expect(contactAsked(contacts, "علي")?.name).toBe("علي");
    expect(contactAsked(contacts, "منى")?.name).toBe("منى");
    expect(contactAsked(contacts, "مومن")?.name).toBe("مؤمن");
    expect(contactAsked(contacts, "وايل")?.name).toBe("وائل");
    expect(contactAsked(contacts, "فواد")?.name).toBe("فؤاد");
    expect(contactAsked(contacts, "كريم")?.name).toBe("كريم حسن");
    for (const unknown of ["علياء", "عليا", "أم علي", "ابو علي", "علي مراد", "منير"]) {
      expect(contactAsked(contacts, unknown), unknown).toBeNull();
    }
    expect(contactKey("مؤمن")).toBe(contactKey("مومن"));
    expect(pickContact(contacts, "فواد")?.id).toBe(5);
  });

  it("does not index bare kunya or title prefixes as standalone aliases for multi-word contacts", () => {
    const resolve = personResolver([
      { id: 1, name: "أم علي" },
      { id: 2, name: "أبو مازن" },
      { id: 3, name: "عبد الرحمن" },
      { id: 4, name: "الشيخ علي" },
      { id: 5, name: "الحاج محمود" },
      { id: 6, name: "دكتور طارق" },
    ]);
    for (const bare of ["أم", "ام", "أبو", "ابو", "عبد", "الشيخ", "شيخ", "الحاج", "حاج", "دكتور", "الدكتور"]) {
      expect(resolve(bare), `bare «${bare}» should not match`).toBeUndefined();
    }
    expect(resolve("أم علي")?.id).toBe(1);
    expect(resolve("ابو مازن")?.id).toBe(2);
    expect(resolve("عبد الرحمن")?.id).toBe(3);
    expect(resolve("الشيخ علي")?.id).toBe(4);
    expect(resolve("شيخ علي")?.id).toBe(4);
    expect(resolve("الحاج محمود")?.id).toBe(5);
    expect(resolve("دكتور طارق")?.id).toBe(6);
  });
});
