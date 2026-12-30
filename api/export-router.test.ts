import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { Hono } from "hono";
import {
  EXPORTS_AT_ONCE,
  MAX_EXPORT_WAITERS,
  ExportAbortedError,
  ExportQueueFullError,
  acquireExportSlot,
  exportRow,
  generateExcelBuffer,
  streamAdminUsersExport,
} from "./export-router";
import type { Context } from "./context";
import { TAXONOMY_VERSION, taxonomyCategory, taxonomySub } from "../contracts/taxonomy";

describe("an exported row", () => {
  const base = { amount: "150.00", category: "أكل وشرب", subCategory: "مطعم", description: "غدا", source: "ai_parsed" };

  it("is dated by Cairo's day, not the UTC one", () => {
    // 23:30 in Cairo on the 20th is still the 20th, though it is 20:30 UTC; 00:30 Cairo on the 21st is 21:30 UTC on the 20th.
    expect(exportRow({ ...base, type: "expense", date: new Date("2026-09-20T21:30:00Z") }).التاريخ).toBe("2026-09-21");
  });

  it("names transfers, investments and refunds instead of calling them spending", () => {
    const at = new Date("2026-09-20T10:00:00Z");
    expect(exportRow({ ...base, type: "transfer", date: at }).النوع).toBe("تحويل");
    expect(exportRow({ ...base, type: "investment", date: at }).النوع).toBe("استثمار");
    expect(exportRow({ ...base, type: "income", date: at }).النوع).toBe("دخل");
    const refund = exportRow({ ...base, type: "expense", amount: "-300", date: at });
    expect([refund.النوع, refund.المبلغ]).toEqual(["مرتجع", -300]);
  });

  it("keeps each source's own name and the subcategory", () => {
    const at = new Date("2026-09-20T10:00:00Z");
    expect(exportRow({ ...base, type: "expense", date: at }).المصدر).toBe("مكتوب");
    expect(exportRow({ ...base, type: "expense", source: "sms", date: at }).المصدر).toBe("رسالة بنك");
    expect(exportRow({ ...base, type: "expense", source: "image", date: at }).المصدر).toBe("إيصال");
    expect(exportRow({ ...base, type: "expense", date: at })["الفئة الفرعية"]).toBe("مطعم");
  });

  it("exports the saved purpose when known and falls back to the original filing", () => {
    const row = { ...base, type: "expense", date: new Date("2026-09-20T10:00:00Z"), purposeCategoryId: "dining", purposeSubId: "other" };
    expect(exportRow({ ...row, purposeVersion: TAXONOMY_VERSION })).toMatchObject({
      الفئة: taxonomyCategory("dining")!.nameAr,
      "الفئة الفرعية": taxonomySub("dining", "other")!.nameAr,
    });
    expect(exportRow({ ...row, purposeVersion: "unknown" })).toMatchObject({ الفئة: base.category, "الفئة الفرعية": base.subCategory });
  });

  it("includes placeHint and paymentMethod columns in the exported row", () => {
    const row = exportRow({
      ...base,
      type: "expense",
      date: new Date("2026-09-20T10:00:00Z"),
      placeHint: "كشري التحرير",
      paymentMethod: "card",
    });
    expect(row.المكان).toBe("كشري التحرير");
    expect(row["طريقة الدفع"]).toBe("card");
  });

  it("includes Cairo time, account, person and scope in Arabic and English", () => {
    const at = new Date("2026-09-20T21:30:00Z"); // 2026-09-21 00:30 Cairo (EEST, UTC+3)
    const options = {
      wallets: new Map([[7, "CIB"]]),
      contacts: new Map([[3, "أحمد"]]),
      businesses: new Map([[2, "المكتب"]]),
    };
    const ar = exportRow(
      { ...base, type: "expense", date: at, walletId: 7, contactId: 3, businessId: 2 },
      options,
    );
    expect(ar).toMatchObject({
      التاريخ: "2026-09-21",
      الوقت: "00:30",
      الحساب: "CIB",
      الشخص: "أحمد",
      النطاق: "المكتب",
    });
    const en = exportRow(
      { ...base, type: "expense", amount: "-50", date: at, source: "voice", walletId: 7, businessId: null },
      { ...options, language: "en" },
    );
    expect(en).toMatchObject({
      Date: "2026-09-21",
      Time: "00:30",
      Type: "Refund",
      Amount: -50,
      Account: "CIB",
      Scope: "Personal",
      Source: "Voice",
    });
  });

  it("writes rightToLeft only for Arabic XLSX and omits it for English XLSX", async () => {
    const arBase64 = await generateExcelBuffer("المصاريف", [{ التاريخ: "2026-09-21", المبلغ: 150 }]);
    const arBook = new ExcelJS.Workbook();
    await arBook.xlsx.load(Buffer.from(arBase64, "base64") as unknown as ExcelJS.Buffer);
    expect(arBook.worksheets[0].views[0]?.rightToLeft).toBe(true);

    const enBase64 = await generateExcelBuffer("Expenses", [{ Date: "2026-09-21", Amount: 150 }], {
      rightToLeft: false,
    });
    const enBook = new ExcelJS.Workbook();
    await enBook.xlsx.load(Buffer.from(enBase64, "base64") as unknown as ExcelJS.Buffer);
    expect(enBook.worksheets[0].views[0]?.rightToLeft).toBeFalsy();
  });
});

describe("streamAdminUsersExport authorization and routing", () => {
  const makeApp = (ctx: Context) => {
    const app = new Hono();
    app.post("/api/admin/export/users", (c) => streamAdminUsersExport(c, ctx));
    return app;
  };

  it("registers POST /api/admin/export/users in api/boot.ts and not GET", () => {
    const bootSource = fs.readFileSync(path.resolve(__dirname, "boot.ts"), "utf8");
    expect(bootSource).toContain('app.post("/api/admin/export/users"');
    expect(bootSource).not.toContain('app.get("/api/admin/export/users"');
  });

  it("rejects unauthenticated, non-admin, and unverified staff sessions", async () => {
    const postCsv = () => new Request("http://localhost/api/admin/export/users?format=csv", { method: "POST" });

    const anon = await makeApp({ user: null, req: postCsv(), ip: "127.0.0.1" }).request(postCsv());
    expect(anon.status).toBe(401);

    const member = await makeApp({
      user: { id: 1, name: "User", type: "local", role: "user", plan: "ultra" },
      req: postCsv(),
      ip: "127.0.0.1",
    }).request(postCsv());
    expect(member.status).toBe(403);

    const moderator = await makeApp({
      user: { id: 2, name: "Mod", type: "local", role: "moderator", plan: "free", staffUntil: Date.now() + 60_000 },
      req: postCsv(),
      ip: "127.0.0.1",
    }).request(postCsv());
    expect(moderator.status).toBe(403);

    const unverifiedAdmin = await makeApp({
      user: { id: 3, name: "Admin", type: "local", role: "admin", plan: "free" },
      req: postCsv(),
      ip: "127.0.0.1",
    }).request(postCsv());
    expect(unverifiedAdmin.status).toBe(403);

    const expiredAdmin = await makeApp({
      user: { id: 3, name: "Admin", type: "local", role: "admin", plan: "free", staffUntil: Date.now() - 1_000 },
      req: postCsv(),
      ip: "127.0.0.1",
    }).request(postCsv());
    expect(expiredAdmin.status).toBe(403);

    const badFormatReq = new Request("http://localhost/api/admin/export/users?format=xlsx", { method: "POST" });
    const badFormat = await makeApp({
      user: { id: 3, name: "Admin", type: "local", role: "admin", plan: "free", staffUntil: Date.now() + 60_000 },
      req: badFormatReq,
      ip: "127.0.0.1",
    }).request(badFormatReq);
    expect(badFormat.status).toBe(400);
  });

  it("handles aborted request signals cleanly without leaking an export slot", async () => {
    const adminCtx = (req: Request): Context => ({
      user: { id: 31, name: "Admin", type: "local", role: "admin", plan: "free", staffUntil: Date.now() + 60_000 },
      req,
      ip: "127.0.0.1",
    });

    // Already-aborted request returns 499 without taking a slot.
    const preAborted = new AbortController();
    preAborted.abort();
    const preReq = new Request("http://localhost/api/admin/export/users?format=csv", {
      method: "POST",
      signal: preAborted.signal,
    });
    const preRes = await makeApp(adminCtx(preReq)).request(preReq);
    expect(preRes.status).toBe(499);

    // Queued request aborted while waiting for a slot returns 499 and leaks zero slots.
    const active: (() => void)[] = [];
    for (let i = 0; i < EXPORTS_AT_ONCE; i += 1) {
      active.push(await acquireExportSlot());
    }

    const queuedController = new AbortController();
    const queuedReq = new Request("http://localhost/api/admin/export/users?format=csv", {
      method: "POST",
      signal: queuedController.signal,
    });
    const queuedResponsePromise = makeApp(adminCtx(queuedReq)).request(queuedReq);
    await Promise.resolve();
    queuedController.abort();

    const queuedRes = await queuedResponsePromise;
    expect(queuedRes.status).toBe(499);

    for (const release of active) release();

    // Every slot must be immediately reusable after active exports release.
    const reacquired: (() => void)[] = [];
    for (let i = 0; i < EXPORTS_AT_ONCE; i += 1) {
      reacquired.push(await acquireExportSlot());
    }
    for (const release of reacquired) release();
  });

  it("returns 429 JSON when the export wait queue is full", async () => {
    const active: (() => void)[] = [];
    const queuedControllers: AbortController[] = [];
    const queuedPromises: Promise<() => void>[] = [];
    try {
      for (let i = 0; i < EXPORTS_AT_ONCE; i += 1) {
        active.push(await acquireExportSlot());
      }
      for (let i = 0; i < MAX_EXPORT_WAITERS; i += 1) {
        const controller = new AbortController();
        queuedControllers.push(controller);
        queuedPromises.push(acquireExportSlot(controller.signal));
      }

      const overflowReq = new Request("http://localhost/api/admin/export/users?format=csv", { method: "POST" });
      const overflowRes = await makeApp({
        user: { id: 32, name: "Admin", type: "local", role: "admin", plan: "free", staffUntil: Date.now() + 60_000 },
        req: overflowReq,
        ip: "127.0.0.1",
      }).request(overflowReq);
      expect(overflowRes.status).toBe(429);
      const body = (await overflowRes.json()) as { error?: { code?: string; message?: string } };
      expect(body.error?.code).toBe("TOO_MANY_REQUESTS");
      expect(body.error?.message).toContain("المحاولة بعد لحظات");
    } finally {
      for (const controller of queuedControllers) controller.abort();
      await Promise.allSettled(queuedPromises);
      for (const release of active) release();
    }
  });
});

describe("acquireExportSlot", () => {
  it("removes aborted queued waiters, makes release idempotent, and leaves all slots reusable", async () => {
    const active: (() => void)[] = [];
    for (let i = 0; i < EXPORTS_AT_ONCE; i += 1) {
      active.push(await acquireExportSlot());
    }

    const fourthController = new AbortController();
    const fourthPromise = acquireExportSlot(fourthController.signal);
    fourthController.abort();
    await expect(fourthPromise).rejects.toBeInstanceOf(ExportAbortedError);

    // Calling release twice on an active slot must be idempotent.
    active[0]();
    active[0]();
    for (let i = 1; i < active.length; i += 1) active[i]();

    // All 3 slots should be free and immediately acquirable.
    const reacquired: (() => void)[] = [];
    for (let i = 0; i < EXPORTS_AT_ONCE; i += 1) {
      reacquired.push(await acquireExportSlot());
    }
    for (const release of reacquired) release();
  });

  it("rejects immediately when the wait queue exceeds MAX_EXPORT_WAITERS", async () => {
    const active: (() => void)[] = [];
    const queuedControllers: AbortController[] = [];
    const queuedPromises: Promise<() => void>[] = [];
    try {
      for (let i = 0; i < EXPORTS_AT_ONCE; i += 1) {
        active.push(await acquireExportSlot());
      }
      for (let i = 0; i < MAX_EXPORT_WAITERS; i += 1) {
        const controller = new AbortController();
        queuedControllers.push(controller);
        queuedPromises.push(acquireExportSlot(controller.signal));
      }

      await expect(acquireExportSlot()).rejects.toBeInstanceOf(ExportQueueFullError);
    } finally {
      for (const controller of queuedControllers) controller.abort();
      await Promise.allSettled(queuedPromises);
      for (const release of active) release();
    }
  });
});
