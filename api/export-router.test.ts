import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { Hono } from "hono";
import { exportRow, generateExcelBuffer, streamAdminUsersExport } from "./export-router";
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

describe("streamAdminUsersExport authorization", () => {
  const makeApp = (ctx: Context) => {
    const app = new Hono();
    app.get("/api/admin/export/users", (c) => streamAdminUsersExport(c, ctx));
    return app;
  };

  it("rejects unauthenticated, non-admin, and unverified staff sessions", async () => {
    const baseReq = new Request("http://localhost/api/admin/export/users?format=csv");

    const anon = await makeApp({ user: null, req: baseReq, ip: "127.0.0.1" }).request(baseReq);
    expect(anon.status).toBe(401);

    const member = await makeApp({
      user: { id: 1, name: "User", type: "local", role: "user", plan: "ultra" },
      req: baseReq,
      ip: "127.0.0.1",
    }).request(baseReq);
    expect(member.status).toBe(403);

    const moderator = await makeApp({
      user: { id: 2, name: "Mod", type: "local", role: "moderator", plan: "free", staffUntil: Date.now() + 60_000 },
      req: baseReq,
      ip: "127.0.0.1",
    }).request(baseReq);
    expect(moderator.status).toBe(403);

    const unverifiedAdmin = await makeApp({
      user: { id: 3, name: "Admin", type: "local", role: "admin", plan: "free" },
      req: baseReq,
      ip: "127.0.0.1",
    }).request(baseReq);
    expect(unverifiedAdmin.status).toBe(403);

    const expiredAdmin = await makeApp({
      user: { id: 3, name: "Admin", type: "local", role: "admin", plan: "free", staffUntil: Date.now() - 1_000 },
      req: baseReq,
      ip: "127.0.0.1",
    }).request(baseReq);
    expect(expiredAdmin.status).toBe(403);

    const badFormat = await makeApp({
      user: { id: 3, name: "Admin", type: "local", role: "admin", plan: "free", staffUntil: Date.now() + 60_000 },
      req: new Request("http://localhost/api/admin/export/users?format=xlsx"),
      ip: "127.0.0.1",
    }).request("http://localhost/api/admin/export/users?format=xlsx");
    expect(badFormat.status).toBe(400);
  });
});
