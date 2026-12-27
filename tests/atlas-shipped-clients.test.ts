/**
 * Verifies that the generated atlas tracks the two shipped clients (`mobile/` and `admin/src/`) rather than the parked
 * website in `src/`, and that retired public tRPC procedures are no longer mounted on `appRouter`.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appRouter } from "../api/router";
import { completeGoogleOAuthCallback } from "../api/auth-router";
import { listInstallmentPlansForUser } from "../api/services/installments";

const ROOT = process.cwd();

function walk(dir: string, predicate: (file: string) => boolean, out: string[] = []): string[] {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return out;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", ".git", "dist", "build", ".dart_tool", "generated", "l10n"].includes(entry.name)) continue;
      walk(rel, predicate, out);
    } else if (predicate(rel)) {
      out.push(rel);
    }
  }
  return out;
}

describe("atlas tracks shipped clients (mobile/ and admin/src/)", () => {
  it("drops docs/atlas/frontend.md and lists commitments.pay with its Flutter screen in docs/atlas/api.md", () => {
    expect(fs.existsSync(path.join(ROOT, "docs/atlas/frontend.md"))).toBe(false);
    const apiMd = fs.readFileSync(path.join(ROOT, "docs/atlas/api.md"), "utf8");
    expect(apiMd).not.toContain("Called from src/");
    expect(apiMd).not.toContain("Procedures with no caller in src/");
    const payRow = apiMd.split("\n").find((line) => line.startsWith("| `commitments.pay` |"));
    expect(payRow).toBeDefined();
    expect(payRow).toContain("commitments_screen.dart");

    const createWalletRow = apiMd.split("\n").find((line) => line.startsWith("| `wallet.createWallet` |"));
    expect(createWalletRow).toBeDefined();
    expect(createWalletRow).toContain("wallet_form.dart");
    expect(createWalletRow).not.toContain("business_screen.dart");
  });

  it("matches the uncalled procedure list in docs/atlas/api.md against a direct scan of mobile/ and admin/src/", () => {
    const apiMd = fs.readFileSync(path.join(ROOT, "docs/atlas/api.md"), "utf8");
    const sectionIdx = apiMd.indexOf("## Procedures with no caller in mobile/ or admin/src/");
    expect(sectionIdx).toBeGreaterThan(-1);
    const listedUncalled = [...apiMd.slice(sectionIdx).matchAll(/`([a-zA-Z0-9_]+\.[a-zA-Z0-9_]+)`/g)].map((m) => m[1]);

    const dartFiles = [
      ...walk("mobile/app/lib", (f) => f.endsWith(".dart") && !f.endsWith(".g.dart")),
      ...walk("mobile/packages", (f) => f.includes("/lib/") && f.endsWith(".dart") && !f.endsWith(".g.dart")),
    ];
    const adminFiles = walk("admin/src", (f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f));

    const calledByShipped = new Set<string>();
    for (const file of dartFiles) {
      const text = fs.readFileSync(path.join(ROOT, file), "utf8");
      for (const m of text.matchAll(/\bProcedures\s*\.\s*([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\b/g)) {
        calledByShipped.add(`${m[1]}.${m[2]}`);
      }
    }
    for (const file of adminFiles) {
      const text = fs.readFileSync(path.join(ROOT, file), "utf8");
      for (const m of text.matchAll(/\b(?:trpc|utils)\s*\.\s*([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\s*\.\s*(?:use(?:Query|Mutation|InfiniteQuery|SuspenseQuery|SuspenseInfiniteQuery|PrefetchQuery|Subscription)|invalidate|fetch|prefetch|setData|getData|refetch|cancel|ensureData|reset|setInfiniteData|getInfiniteData|fetchInfinite|prefetchInfinite)\b/g)) {
        calledByShipped.add(`${m[1]}.${m[2]}`);
      }
    }

    const allProcedures = Object.keys(appRouter._def.procedures).sort();
    const expectedUncalled = allProcedures.filter((p) => !calledByShipped.has(p));
    expect(listedUncalled).toEqual(expectedUncalled);
  });
});

describe("retired procedures are no longer mounted on appRouter", () => {
  const retired = [
    "adminWhatsapp.broadcastMessage",
    "adminWhatsapp.broadcastTemplate",
    "adminWhatsapp.clearQueue",
    "adminWhatsapp.getUsers",
    "adminWhatsapp.startService",
    "adminWhatsapp.stopService",
    "adminWhatsapp.toggleOtpVerification",
    "ads.impression",
    "ai.learnWord",
    "ai.speechToText",
    "analytics.getAllUserStats",
    "analytics.getDashboardStats",
    "analytics.getMyAnalytics",
    "auth.googleCallback",
    "capture.answerWalletOffer",
    "capture.atmCash",
    "capture.autoOffers",
    "capture.setAuto",
    "capture.walletOffers",
    "captureAdmin.timeline",
    "localAuth.deleteUser",
    "localAuth.getStats",
    "localAuth.listUsers",
    "localAuth.updateRole",
    "localAuth.verifyOtp",
    "pro.listSubscriptions",
    "profile.getMyProfile",
    "profile.getQuestions",
    "profile.refreshInferences",
    "seo.delete",
    "seo.list",
    "seo.upsert",
    "session.listAll",
    "session.stats",
    "session.trackEvent",
    "support.getById",
  ];

  it("exposes none of the retired procedures as public tRPC endpoints", () => {
    const mounted = new Set(Object.keys(appRouter._def.procedures));
    for (const proc of retired) {
      expect(mounted.has(proc), `${proc} should not be mounted`).toBe(false);
    }
  });

  it("keeps internal helpers available as plain server functions", () => {
    expect(typeof completeGoogleOAuthCallback).toBe("function");
    expect(typeof listInstallmentPlansForUser).toBe("function");
  });
});
