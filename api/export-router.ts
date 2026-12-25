import { TRPCError } from "@trpc/server";
import { logAdminAction } from "./lib/admin-audit";
import { z } from "zod";
import {
  router,
  authedProcedure,
  adminProcedure,
  proReportProcedure,
} from "./middleware";
import { wrapReportAsPrintableHtml } from "./services/pro-report-engine";
import { loadMonthlyReportFigures, presentReport, readStoredReport } from "./services/monthly-report";
import { monthlySummaryPeriod } from "./services/report-language";
import { getSmartProfile } from "./services/user-profile-service";
import { translateText } from "./lib/messages/translate";
import { db } from "./queries/connection";
import { aiSummaries, expenses, users, localUsers } from "../db/schema";
import { eq, and, desc, isNull, lt, lte, ne, or, type SQL } from "drizzle-orm";
import { businessDateKey } from "./lib/app-time";
import { XlsxWriter } from "./lib/xlsx-writer";
import { financialBucket, type StoredMovement } from "../contracts/ledger-movement";
import { ledgerBucketSql, ledgerDateRange } from "./services/ledger-semantics";
import { labelsFromColumns, type PurposeColumns } from "./services/recording/saved-reading";

export const FORMULA_TRIGGERS = ["=", "+", "-", "@", "\t", "\r"];

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) by prepending a single quote (')
 * to strings that begin with formula trigger characters (=, +, -, @, \t, \r).
 * Normal text, numbers, and booleans are preserved as-is.
 */
export function sanitizeSpreadsheetField<T>(value: T): T | string {
  if (value === null || value === undefined) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;

  const str = String(value);
  if (str.length === 0) return str;

  const firstChar = str.charAt(0);
  if (FORMULA_TRIGGERS.includes(firstChar)) {
    return `'${str}`;
  }
  return str;
}

/**
 * Helper: Generate CSV string with RFC 4180 escaping and formula sanitization.
 */
export function generateCsv(rows: Record<string, unknown>[]): string {
  return rows.length === 0 ? "" : csvLines(Object.keys(rows[0]), rows, true);
}

function csvLines(headers: readonly string[], rows: Record<string, unknown>[], withHeader: boolean): string {
  const quoted = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const lines = rows.map((row) =>
    headers.map((header) => quoted(String(sanitizeSpreadsheetField(row[header]) ?? ""))).join(","),
  );
  return [...(withHeader ? [headers.map(quoted).join(",")] : []), ...lines].join("\r\n");
}

/** Column names and rows as an Excel sheet writes them, with formulas neutralized. */
const sheetCells = (headers: readonly string[], row: Record<string, unknown>) =>
  headers.map((header) => {
    const value = sanitizeSpreadsheetField(row[header]);
    return typeof value === "number" || value === null || value === undefined ? value : String(value);
  });

/** A right-to-left Excel file of `rows`, as base64. */
export async function generateExcelBuffer(
  sheetName: string,
  rows: Record<string, unknown>[],
): Promise<string> {
  const headers = Object.keys(rows[0] ?? {});
  const sheet = new XlsxWriter(sheetName, headers);
  await sheet.addRows(rows.map((row) => sheetCells(headers, row)));
  return (await sheet.finish()).toString("base64");
}

const TYPE_LABELS: Record<string, string> = {
  income: "دخل",
  expense: "مصروف",
  transfer: "تحويل",
  investment: "استثمار",
};

const SOURCE_LABELS: Record<string, string> = {
  manual: "يدوي",
  ai_parsed: "مكتوب",
  voice: "صوت",
  image: "إيصال",
  sms: "رسالة بنك",
};

/** The columns of the file, in order. */
const EXPORT_HEADERS = ["التاريخ", "النوع", "المبلغ", "الفئة", "الفئة الفرعية", "الوصف", "المصدر"] as const;
type ExportedRow = Record<(typeof EXPORT_HEADERS)[number], string | number>;

/**
 * One exported row. The day is Cairo's (golden rule 6), a transfer or an investment is named as such rather than as
 * spending, a refund (an expense saved negative, decision 0010) is named مرتجع with its signed amount so a column sum
 * is still the net, and every source keeps its own name.
 */
export function exportRow(e: PurposeColumns & StoredMovement & {
  date: Date;
  type: string;
  amount: string | number;
  category: string;
  subCategory?: string | null;
  description?: string | null;
  source?: string | null;
}): ExportedRow {
  const amount = Number(e.amount);
  const purpose = labelsFromColumns(e);
  return {
    التاريخ: businessDateKey(e.date),
    النوع: e.type === "expense" && amount < 0 ? "مرتجع" : (TYPE_LABELS[financialBucket(e)] ?? e.type),
    المبلغ: amount,
    الفئة: purpose?.categoryAr ?? e.category,
    "الفئة الفرعية": purpose?.subAr ?? (e.subCategory || ""),
    الوصف: e.description || "",
    المصدر: SOURCE_LABELS[e.source ?? "manual"] ?? e.source ?? "",
  };
}

const EXPORT_COLUMNS = {
  id: expenses.id,
  date: expenses.date,
  type: expenses.type,
  amount: expenses.amount,
  category: expenses.category,
  subCategory: expenses.subCategory,
  description: expenses.description,
  source: expenses.source,
  movementKind: expenses.movementKind,
  movement: expenses.movement,
  purposeCategoryId: expenses.purposeCategoryId,
  purposeSubId: expenses.purposeSubId,
  purposeVersion: expenses.purposeVersion,
};

/** How many entries one query reads: ten years of a busy ledger is a few dozen of these. */
const EXPORT_PAGE = 1_000;

/** Every matching entry, newest first, a page at a time until none is left. Nothing caps it: a file is all or an error. */
async function* exportPages(conditions: SQL[]) {
  let last: { id: number; date: Date } | undefined;
  while (true) {
    const page = await db
      .select(EXPORT_COLUMNS)
      .from(expenses)
      .where(and(
        ...conditions,
        // The first of the two bounds is implied by the second, and lets the owner's date index start there.
        ...(last ? [lte(expenses.date, last.date), or(lt(expenses.date, last.date), lt(expenses.id, last.id))!] : []),
      ))
      .orderBy(desc(expenses.date), desc(expenses.id))
      .limit(EXPORT_PAGE);
    if (page.length) yield page.map(exportRow);
    if (page.length < EXPORT_PAGE) return;
    last = page[page.length - 1];
  }
}

/** Files being prepared in this process: each holds its text in memory, so the others wait their turn. */
const EXPORTS_AT_ONCE = 3;
let running = 0;
const waiting: (() => void)[] = [];

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running >= EXPORTS_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
  try {
    return await work();
  } finally {
    // The place goes to the next in line, or is free again.
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

export const exportRouter = router({
  // ─── Export My Expenses ───
  myExpenses: authedProcedure
    .input(
      z.object({
        format: z.enum(["json", "csv", "xlsx"]),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        type: z.enum(["income", "expense", "all"]).default("all"),
        businessId: z.number().int().positive().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const conditions: SQL[] = [
        eq(expenses.userId, ctx.user.id),
        eq(expenses.userType, ctx.user.type),
        ...ledgerDateRange(input),
      ];
      if (input.type !== "all") conditions.push(eq(ledgerBucketSql, input.type));
      if (input.businessId === null) conditions.push(or(isNull(expenses.businessId), eq(expenses.businessId, 0))!);
      else if (input.businessId !== undefined) conditions.push(eq(expenses.businessId, input.businessId));

      const filename = `expenses_${ctx.user.id}.${input.format}`;
      return inTurn(async () => {
        if (input.format === "json") {
          const data: ExportedRow[] = [];
          for await (const rows of exportPages(conditions)) for (const row of rows) data.push(row);
          return { format: "json" as const, data, filename };
        }

        if (input.format === "csv") {
          const parts = [csvLines(EXPORT_HEADERS, [], true)];
          for await (const rows of exportPages(conditions)) parts.push(csvLines(EXPORT_HEADERS, rows, false));
          return { format: "csv" as const, data: parts.join("\r\n"), filename };
        }

        const sheet = new XlsxWriter("المصاريف", [...EXPORT_HEADERS]);
        for await (const rows of exportPages(conditions)) {
          await sheet.addRows(rows.map((row) => sheetCells(EXPORT_HEADERS, row)));
        }
        return { format: "xlsx" as const, data: (await sheet.finish()).toString("base64"), filename };
      });
    }),

  monthlyReportHtml: proReportProcedure
    .input(
      z.object({
        month: z.string().regex(/^\d{4}-\d{2}$/),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const language = ctx.language ?? "ar";
      const otherLanguage = language === "en" ? "ar" : "en";
      const [preferred] = await db
        .select()
        .from(aiSummaries)
        .where(
          and(
            eq(aiSummaries.userId, ctx.user.id),
            eq(aiSummaries.userType, ctx.user.type),
            eq(aiSummaries.period, monthlySummaryPeriod(language)),
            eq(aiSummaries.periodValue, input.month),
            ne(aiSummaries.model, "backend"),
          ),
        )
        .limit(1);
      const saved =
        preferred ??
        (
          await db
            .select()
            .from(aiSummaries)
            .where(
              and(
                eq(aiSummaries.userId, ctx.user.id),
                eq(aiSummaries.userType, ctx.user.type),
                eq(aiSummaries.period, monthlySummaryPeriod(otherLanguage)),
                eq(aiSummaries.periodValue, input.month),
                ne(aiSummaries.model, "backend"),
              ),
            )
            .limit(1)
        )[0];

      if (!saved) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: translateText("تقرير الشهر ده لسه ما اتعملش. اعمله الأول وبعدين صدّره.", language),
        });
      }

      const profile = await getSmartProfile(ctx.user.id, ctx.user.type);
      const salaryDay = Number((profile.financialInfo as { salaryDay?: unknown }).salaryDay) || 0;
      const { figures } = await loadMonthlyReportFigures({ userId: ctx.user.id, userType: ctx.user.type, salaryDay }, input.month);
      const report = presentReport(readStoredReport(saved.content), figures, language, saved.createdAt ?? new Date());
      const html = wrapReportAsPrintableHtml(report, input.month, ctx.user.name, language);
      return {
        format: "html",
        filename: `smartspend-report-${input.month}.html`,
        data: html,
      };
    }),

  // ─── Export All Users (Admin only) ───
  allUsers: adminProcedure
    .input(z.object({ format: z.enum(["json", "csv", "xlsx"]) }))
    .mutation(async ({ ctx, input }) => {
      // Names, phone numbers and emails leave the server here, so every export is in the audit log.
      await logAdminAction(ctx, { action: "EXPORT_ALL_USERS", targetType: "users", targetId: "all", details: { format: input.format } });
      const oauthUsers = await db
        .select({
          name: users.name,
          email: users.email,
          role: users.role,
          plan: users.plan,
          lastSignInAt: users.lastSignInAt,
        })
        .from(users)
        .limit(5000);

      const localUsersList = await db
        .select({
          name: localUsers.name,
          phone: localUsers.phone,
          email: localUsers.email,
          role: localUsers.role,
          plan: localUsers.plan,
          lastSignInAt: localUsers.lastSignInAt,
        })
        .from(localUsers)
        .limit(5000);

      // Every row carries every column, in this order: the file's headings are read off the first row.
      const formatted = [
        ...oauthUsers.map((u) => ({
          النوع: "OAuth",
          الاسم: u.name,
          التليفون: "",
          الايميل: u.email || "",
          الدور: u.role,
          الخطة: u.plan,
          "آخر دخول": u.lastSignInAt ? new Date(u.lastSignInAt).toISOString() : "",
        })),
        ...localUsersList.map((u) => ({
          النوع: "Local",
          الاسم: u.name,
          التليفون: u.phone,
          الايميل: u.email || "",
          الدور: u.role,
          الخطة: u.plan,
          "آخر دخول": u.lastSignInAt ? new Date(u.lastSignInAt).toISOString() : "",
        })),
      ];

      if (input.format === "json") {
        return {
          format: "json" as const,
          data: formatted,
          filename: "users_export.json",
        };
      }

      if (input.format === "csv") {
        return {
          format: "csv" as const,
          data: generateCsv(formatted),
          filename: "users_export.csv",
        };
      }

      const base64Data = await generateExcelBuffer("المستخدمين", formatted);
      return {
        format: "xlsx" as const,
        data: base64Data,
        filename: "users_export.xlsx",
      };
    }),
});
