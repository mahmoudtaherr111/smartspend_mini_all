import type { Context as HonoContext } from "hono";
import { TRPCError } from "@trpc/server";
import type { Context } from "./context";
import { logAdminAction } from "./lib/admin-audit";
import { env } from "./lib/env";
import { isIpInAllowlist } from "./lib/proxy-list";
import { z } from "zod";
import {
  router,
  authedProcedure,
  adminProcedure,
  hasOpenStaffSession,
  proReportProcedure,
  userRateLimiter,
} from "./middleware";
import { askingFor } from "./queries/limits";
import { wrapReportAsPrintableHtml } from "./services/pro-report-engine";
import { loadMonthlyReportFigures, presentReport, readStoredReport } from "./services/monthly-report";
import { monthlySummaryPeriod } from "./services/report-language";
import { getSmartProfile } from "./services/user-profile-service";
import { translateText } from "./lib/messages/translate";
import { db } from "./queries/connection";
import { aiSummaries, expenses, localUsers, userBusinesses, userContacts, userWallets, users } from "../db/schema";
import { eq, and, asc, desc, gt, isNull, lt, lte, ne, or, type SQL } from "drizzle-orm";
import { businessTimeLabel } from "./lib/app-time";
import { XlsxWriter, type XlsxWriterOptions } from "./lib/xlsx-writer";
import { financialBucket, type StoredMovement } from "../contracts/ledger-movement";
import { ledgerBucketSql, ledgerDateRange } from "./services/ledger-semantics";
import { entryExportColumns } from "./services/ledger-columns";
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

/** An Excel file of `rows`, as base64; defaults to right-to-left. */
export async function generateExcelBuffer(
  sheetName: string,
  rows: Record<string, unknown>[],
  options?: XlsxWriterOptions,
): Promise<string> {
  const headers = Object.keys(rows[0] ?? {});
  const sheet = new XlsxWriter(sheetName, headers, options);
  await sheet.addRows(rows.map((row) => sheetCells(headers, row)));
  return (await sheet.finish()).toString("base64");
}

const TYPE_LABELS_AR: Record<string, string> = {
  income: "دخل",
  expense: "مصروف",
  transfer: "تحويل",
  investment: "استثمار",
};

const TYPE_LABELS_EN: Record<string, string> = {
  income: "Income",
  expense: "Expense",
  transfer: "Transfer",
  investment: "Investment",
};

const SOURCE_LABELS_AR: Record<string, string> = {
  manual: "يدوي",
  ai_parsed: "مكتوب",
  voice: "صوت",
  image: "إيصال",
  sms: "رسالة بنك",
};

const SOURCE_LABELS_EN: Record<string, string> = {
  manual: "Manual",
  ai_parsed: "Typed",
  voice: "Voice",
  image: "Receipt",
  sms: "Bank message",
};

/** The columns of the file, in order. */
export const EXPORT_HEADERS = [
  "التاريخ",
  "الوقت",
  "النوع",
  "المبلغ",
  "الفئة",
  "الفئة الفرعية",
  "الوصف",
  "المكان",
  "طريقة الدفع",
  "الحساب",
  "الشخص",
  "النطاق",
  "المصدر",
] as const;

export const EXPORT_HEADERS_EN = [
  "Date",
  "Time",
  "Type",
  "Amount",
  "Category",
  "Subcategory",
  "Description",
  "Place",
  "Payment method",
  "Account",
  "Person",
  "Scope",
  "Source",
] as const;

const USER_EXPORT_HEADERS = [
  "النوع",
  "الاسم",
  "التليفون",
  "الايميل",
  "الدور",
  "الخطة",
  "آخر دخول",
] as const;

export interface ExportRowOptions {
  language?: "ar" | "en";
  wallets?: ReadonlyMap<number, string>;
  contacts?: ReadonlyMap<number, string>;
  businesses?: ReadonlyMap<number, string>;
}

type ExportedRow = Record<string, string | number>;

/**
 * One exported row. The day and time are Cairo's (golden rule 6), a transfer or an investment is named as such rather
 * than as spending, a refund (an expense saved negative, decision 0010) is named مرتجع / Refund with its signed amount
 * so a column sum is still the net, and every source keeps its own name.
 */
export function exportRow(
  e: PurposeColumns & StoredMovement & {
    date: Date;
    type: string;
    amount: string | number;
    category: string;
    subCategory?: string | null;
    description?: string | null;
    placeHint?: string | null;
    paymentMethod?: string | null;
    source?: string | null;
    walletId?: number | null;
    contactId?: number | null;
    businessId?: number | null;
  },
  options: ExportRowOptions = {},
): ExportedRow {
  const language = options.language ?? "ar";
  const amount = Number(e.amount);
  const purpose = labelsFromColumns(e);
  const timestamp = businessTimeLabel(e.date);
  const date = timestamp.slice(0, 10);
  const time = timestamp.slice(11);
  const account = e.walletId ? (options.wallets?.get(e.walletId) ?? "") : "";
  const person = e.contactId ? (options.contacts?.get(e.contactId) ?? "") : "";
  const isPersonal = !e.businessId || e.businessId === 0;
  const scope = isPersonal
    ? (language === "en" ? "Personal" : "شخصي")
    : (options.businesses?.get(e.businessId!) ?? (language === "en" ? "Business" : "شغل"));

  if (language === "en") {
    return {
      Date: date,
      Time: time,
      Type: e.type === "expense" && amount < 0 ? "Refund" : (TYPE_LABELS_EN[financialBucket(e)] ?? e.type),
      Amount: amount,
      Category: purpose?.categoryEn ?? e.category,
      Subcategory: purpose?.subEn ?? (e.subCategory || ""),
      Description: e.description || "",
      Place: e.placeHint || "",
      "Payment method": e.paymentMethod || "",
      Account: account,
      Person: person,
      Scope: scope,
      Source: SOURCE_LABELS_EN[e.source ?? "manual"] ?? e.source ?? "",
    };
  }

  return {
    التاريخ: date,
    الوقت: time,
    النوع: e.type === "expense" && amount < 0 ? "مرتجع" : (TYPE_LABELS_AR[financialBucket(e)] ?? e.type),
    المبلغ: amount,
    الفئة: purpose?.categoryAr ?? e.category,
    "الفئة الفرعية": purpose?.subAr ?? (e.subCategory || ""),
    الوصف: e.description || "",
    المكان: e.placeHint || "",
    "طريقة الدفع": e.paymentMethod || "",
    الحساب: account,
    الشخص: person,
    النطاق: scope,
    المصدر: SOURCE_LABELS_AR[e.source ?? "manual"] ?? e.source ?? "",
  };
}

/** How many entries one query reads: ten years of a busy ledger is a few dozen of these. */
const EXPORT_PAGE = 1_000;

/** Every matching entry, newest first, a page at a time until none is left. Nothing caps it: a file is all or an error. */
async function* exportPages(conditions: SQL[], options: ExportRowOptions) {
  let last: { id: number; date: Date } | undefined;
  while (true) {
    const page = await db
      .select(entryExportColumns)
      .from(expenses)
      .where(and(
        ...conditions,
        // The first of the two bounds is implied by the second, and lets the owner's date index start there.
        ...(last ? [lte(expenses.date, last.date), or(lt(expenses.date, last.date), lt(expenses.id, last.id))!] : []),
      ))
      .orderBy(desc(expenses.date), desc(expenses.id))
      .limit(EXPORT_PAGE);
    if (page.length) yield page.map((row) => exportRow(row, options));
    if (page.length < EXPORT_PAGE) return;
    last = page[page.length - 1];
  }
}

/** Every user account (OAuth then local), ordered by id, a page at a time until none is left. */
async function* exportUserPages() {
  let lastOAuthId = 0;
  while (true) {
    const page = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        plan: users.plan,
        lastSignInAt: users.lastSignInAt,
      })
      .from(users)
      .where(gt(users.id, lastOAuthId))
      .orderBy(asc(users.id))
      .limit(EXPORT_PAGE);
    if (page.length) {
      yield page.map((u) => ({
        النوع: "OAuth",
        الاسم: u.name,
        التليفون: "",
        الايميل: u.email || "",
        الدور: u.role,
        الخطة: u.plan,
        "آخر دخول": u.lastSignInAt ? new Date(u.lastSignInAt).toISOString() : "",
      }));
    }
    if (page.length < EXPORT_PAGE) break;
    lastOAuthId = page[page.length - 1].id;
  }

  let lastLocalId = 0;
  while (true) {
    const page = await db
      .select({
        id: localUsers.id,
        name: localUsers.name,
        phone: localUsers.phone,
        email: localUsers.email,
        role: localUsers.role,
        plan: localUsers.plan,
        lastSignInAt: localUsers.lastSignInAt,
      })
      .from(localUsers)
      .where(gt(localUsers.id, lastLocalId))
      .orderBy(asc(localUsers.id))
      .limit(EXPORT_PAGE);
    if (page.length) {
      yield page.map((u) => ({
        النوع: "Local",
        الاسم: u.name,
        التليفون: u.phone,
        الايميل: u.email || "",
        الدور: u.role,
        الخطة: u.plan,
        "آخر دخول": u.lastSignInAt ? new Date(u.lastSignInAt).toISOString() : "",
      }));
    }
    if (page.length < EXPORT_PAGE) break;
    lastLocalId = page[page.length - 1].id;
  }
}

/** Files being prepared in this process: each holds work in flight, so the others wait their turn. */
export const EXPORTS_AT_ONCE = 3;
export const MAX_EXPORT_WAITERS = 10;
const EXPORT_QUEUE_FULL_MESSAGE = "في طلبات تصدير كتير دلوقتي، برجاء المحاولة بعد لحظات.";

export class ExportAbortedError extends Error {
  constructor() {
    super("Export aborted");
    this.name = "ExportAbortedError";
  }
}

export class ExportQueueFullError extends Error {
  constructor(message = EXPORT_QUEUE_FULL_MESSAGE) {
    super(message);
    this.name = "ExportQueueFullError";
  }
}

interface ExportWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

let running = 0;
const waiting: ExportWaiter[] = [];

function createSlotRelease(): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    // The place goes to the next waiting caller whose signal is still active, or is free again.
    while (waiting.length > 0) {
      const next = waiting.shift()!;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener("abort", next.onAbort);
      }
      if (next.signal?.aborted) {
        next.reject(new ExportAbortedError());
        continue;
      }
      next.resolve();
      return;
    }
    running -= 1;
  };
}

export async function acquireExportSlot(signal?: AbortSignal): Promise<() => void> {
  if (signal?.aborted) {
    throw new ExportAbortedError();
  }
  if (running < EXPORTS_AT_ONCE) {
    running += 1;
  } else {
    if (waiting.length >= MAX_EXPORT_WAITERS) {
      throw new ExportQueueFullError();
    }
    await new Promise<void>((resolve, reject) => {
      const waiter: ExportWaiter = { resolve, reject, signal };
      if (signal) {
        const onAbort = () => {
          const index = waiting.indexOf(waiter);
          if (index !== -1) {
            waiting.splice(index, 1);
            reject(new ExportAbortedError());
          }
        };
        waiter.onAbort = onAbort;
        signal.addEventListener("abort", onAbort, { once: true });
      }
      waiting.push(waiter);
    });
  }

  const release = createSlotRelease();
  if (signal?.aborted) {
    release();
    throw new ExportAbortedError();
  }
  return release;
}

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  let release: () => void;
  try {
    release = await acquireExportSlot();
  } catch (error) {
    if (error instanceof ExportQueueFullError) {
      throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: error.message });
    }
    throw error;
  }
  try {
    return await work();
  } finally {
    release();
  }
}

const STREAM_ENCODER = new TextEncoder();

/**
 * Authenticated admin HTTP streaming download (`POST /api/admin/export/users?format=csv|json`).
 * Applies the same staff role, network allowlist, second-step session and rate-limit checks as `adminProcedure`,
 * logs `EXPORT_ALL_USERS`, runs each `exportUserPages()` page under `askingFor`, and streams directly with backpressure.
 */
export async function streamAdminUsersExport(c: HonoContext, ctx: Context): Promise<Response> {
  if (!ctx.user) {
    return c.json({ error: { code: "UNAUTHORIZED", message: "يجب تسجيل الدخول أولاً" } }, 401);
  }
  const adminUser = ctx.user;
  if (adminUser.role !== "admin") {
    return c.json({ error: { code: "FORBIDDEN", message: "الصفحة دي للأدمن بس" } }, 403);
  }
  if (!isIpInAllowlist(ctx.ip, env.ADMIN_ALLOWED_IPS)) {
    return c.json(
      { error: { code: "FORBIDDEN", limitKind: "admin_network", message: "مش مسموح تفتح لوحة الإدارة من الشبكة دي." } },
      403,
    );
  }
  if (!hasOpenStaffSession(adminUser)) {
    return c.json(
      {
        error: {
          code: "FORBIDDEN",
          limitKind: "staff_second_step",
          message: "لازم تأكد دخولك بالخطوة التانية عشان تفتح لوحة الإدارة.",
        },
      },
      403,
    );
  }

  try {
    await userRateLimiter.hit(
      `usr:${adminUser.type}:${adminUser.id}`,
      "طلبات كتير جداً! اهدى شوية واستنى شوية.",
    );
  } catch (error) {
    return c.json(
      {
        error: {
          code: "TOO_MANY_REQUESTS",
          message: error instanceof Error ? error.message : "طلبات كتير جداً! اهدى شوية واستنى شوية.",
        },
      },
      429,
    );
  }

  const format = c.req.query("format") ?? "csv";
  if (format !== "csv" && format !== "json") {
    return c.json({ error: { code: "BAD_REQUEST", message: "صيغة التصدير غير مدعومة" } }, 400);
  }

  const signal = c.req.raw.signal;
  if (signal?.aborted) {
    return new Response(null, { status: 499 });
  }

  let release: () => void;
  try {
    release = await acquireExportSlot(signal);
  } catch (error) {
    if (error instanceof ExportAbortedError) {
      return new Response(null, { status: 499 });
    }
    if (error instanceof ExportQueueFullError) {
      return c.json({ error: { code: "TOO_MANY_REQUESTS", message: error.message } }, 429);
    }
    return c.json(
      { error: { code: "INTERNAL_SERVER_ERROR", message: "حصلت مشكلة عندنا. جرّب تاني." } },
      500,
    );
  }

  try {
    if (signal?.aborted) {
      release();
      return new Response(null, { status: 499 });
    }

    await askingFor(adminUser, () =>
      logAdminAction(ctx, {
        action: "EXPORT_ALL_USERS",
        targetType: "users",
        targetId: "all",
        details: { format, streaming: true },
      }),
    );

    if (signal?.aborted) {
      release();
      return new Response(null, { status: 499 });
    }

    const pages = exportUserPages();
    let started = false;
    let wroteJsonRow = false;

    const onAbort = () => {
      release();
      void pages.return(undefined).catch(() => {});
    };
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      release();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (signal?.aborted) {
          cleanup();
          await pages.return(undefined).catch(() => {});
          controller.close();
          return;
        }
        try {
          if (!started) {
            started = true;
            if (format === "csv") {
              controller.enqueue(STREAM_ENCODER.encode(`\uFEFF${csvLines(USER_EXPORT_HEADERS, [], true)}`));
              return;
            }
            controller.enqueue(STREAM_ENCODER.encode("["));
            return;
          }
          while (true) {
            if (signal?.aborted) {
              cleanup();
              await pages.return(undefined).catch(() => {});
              controller.close();
              return;
            }
            const next = await askingFor(adminUser, () => pages.next());
            if (next.done) {
              if (format === "json") controller.enqueue(STREAM_ENCODER.encode("]"));
              controller.close();
              cleanup();
              return;
            }
            const rows = next.value;
            if (rows.length === 0) continue;
            if (format === "csv") {
              controller.enqueue(STREAM_ENCODER.encode(`\r\n${csvLines(USER_EXPORT_HEADERS, rows, false)}`));
            } else {
              const prefix = wroteJsonRow ? "," : "";
              wroteJsonRow = true;
              controller.enqueue(STREAM_ENCODER.encode(prefix + rows.map((row) => JSON.stringify(row)).join(",")));
            }
            return;
          }
        } catch (error) {
          cleanup();
          await pages.return(undefined).catch(() => {});
          controller.error(error);
        }
      },
      async cancel() {
        cleanup();
        await pages.return(undefined).catch(() => {});
      },
    });

    if (signal?.aborted) {
      cleanup();
      await pages.return(undefined).catch(() => {});
      return new Response(null, { status: 499 });
    }

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="users_export.${format}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    release();
    return c.json(
      { error: { code: "INTERNAL_SERVER_ERROR", message: "حصلت مشكلة عندنا. جرّب تاني." } },
      500,
    );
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

      const language = ctx.language === "en" ? "en" : "ar";
      const headers = language === "en" ? EXPORT_HEADERS_EN : EXPORT_HEADERS;
      const sheetName = language === "en" ? "Expenses" : "المصاريف";
      const filename = `expenses_${ctx.user.id}.${input.format}`;
      return inTurn(async () => {
        const [walletRows, contactRows, businessRows] = await Promise.all([
          db
            .select({ id: userWallets.id, name: userWallets.name })
            .from(userWallets)
            .where(and(eq(userWallets.userId, ctx.user.id), eq(userWallets.userType, ctx.user.type))),
          db
            .select({ id: userContacts.id, name: userContacts.name })
            .from(userContacts)
            .where(and(eq(userContacts.userId, ctx.user.id), eq(userContacts.userType, ctx.user.type))),
          db
            .select({ id: userBusinesses.id, name: userBusinesses.name })
            .from(userBusinesses)
            .where(and(eq(userBusinesses.userId, ctx.user.id), eq(userBusinesses.userType, ctx.user.type))),
        ]);
        const rowOptions: ExportRowOptions = {
          language,
          wallets: new Map(walletRows.map((w) => [w.id, w.name])),
          contacts: new Map(contactRows.map((c) => [c.id, c.name])),
          businesses: new Map(businessRows.map((b) => [b.id, b.name])),
        };

        if (input.format === "json") {
          const data: ExportedRow[] = [];
          for await (const rows of exportPages(conditions, rowOptions)) for (const row of rows) data.push(row);
          return { format: "json" as const, data, filename };
        }

        if (input.format === "csv") {
          const parts = [csvLines(headers, [], true)];
          for await (const rows of exportPages(conditions, rowOptions)) parts.push(csvLines(headers, rows, false));
          return { format: "csv" as const, data: parts.join("\r\n"), filename };
        }

        const sheet = new XlsxWriter(sheetName, [...headers], { rightToLeft: language !== "en" });
        for await (const rows of exportPages(conditions, rowOptions)) {
          await sheet.addRows(rows.map((row) => sheetCells(headers, row)));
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

      return inTurn(async () => {
        if (input.format === "json") {
          const data: Record<string, string>[] = [];
          for await (const rows of exportUserPages()) for (const row of rows) data.push(row);
          return {
            format: "json" as const,
            data,
            filename: "users_export.json",
          };
        }

        if (input.format === "csv") {
          const parts = [csvLines(USER_EXPORT_HEADERS, [], true)];
          for await (const rows of exportUserPages()) parts.push(csvLines(USER_EXPORT_HEADERS, rows, false));
          return {
            format: "csv" as const,
            data: parts.join("\r\n"),
            filename: "users_export.csv",
          };
        }

        const sheet = new XlsxWriter("المستخدمين", [...USER_EXPORT_HEADERS]);
        for await (const rows of exportUserPages()) {
          await sheet.addRows(rows.map((row) => sheetCells(USER_EXPORT_HEADERS, row)));
        }
        return {
          format: "xlsx" as const,
          data: (await sheet.finish()).toString("base64"),
          filename: "users_export.xlsx",
        };
      });
    }),
});
