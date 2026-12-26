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

/** A `.replace(...)` / `.replaceAll(...)` that folds alef forms to «ا» or Arabic/Persian digits to Western digits. */
const OWN_LETTER_FOLD = /\.replace(?:All)?\(\s*(?:RegExp\([^)]*[\u0623\u0625\u0622][^)]*\)|\/[^/\n]*[\u0623\u0625\u0622][^/\n]*\/[a-z]*)\s*,\s*["']\u0627["']\s*\)/;
const OWN_DIGIT_FOLD = /\.replace(?:All|AllMapped)?\(\s*(?:RegExp\([^)]*[\u0660-\u0669\u06F0-\u06F9][^)]*\)|\/[^/\n]*[\u0660-\u0669\u06F0-\u06F9][^/\n]*\/[a-z]*)/;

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

  it("rejects hand-written Arabic letter or digit folding outside contracts/arabic-text.ts", () => {
    const files = ["api", "contracts", "admin/src"]
      .flatMap((dir) => walk(dir, [".ts", ".tsx"]))
      .filter((file) => file !== "contracts/arabic-text.ts" && !/\.test\.tsx?$/.test(file));
    const violations: string[] = [];
    for (const file of files) {
      const lines = fs.readFileSync(path.join(ROOT, file), "utf8").split("\n");
      lines.forEach((line, index) => {
        if (OWN_LETTER_FOLD.test(line)) violations.push(`${file}:${index + 1}: own alef folding`);
        if (OWN_DIGIT_FOLD.test(line) && !/["']\s*["']/.test(line)) {
          // Allow stripping digits or adding spaces around digits (not turning them into Western digits).
          if (/0x0660|0660|0x30|fromCharCode|charCodeAt|Number\(|parseInt|digits\[/i.test(line) || /=>/.test(line)) {
            violations.push(`${file}:${index + 1}: own digit folding`);
          }
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it("rejects hand-written Arabic letter or digit folding outside mobile/app/lib/src/core/arabic_text.dart", () => {
    const files = walk("mobile/app/lib", [".dart"])
      .filter((file) => file !== "mobile/app/lib/src/core/arabic_text.dart");
    const violations: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(path.join(ROOT, file), "utf8");
      if (OWN_LETTER_FOLD.test(text)) violations.push(`${file}: own alef folding`);
      if (/\b0x0660\b|\b0x06F0\b/i.test(text)) violations.push(`${file}: own digit folding`);
    }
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
});
