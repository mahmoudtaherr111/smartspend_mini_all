import type { AppLanguage } from "../../contracts/app-language";
import { translateLabel, translateText } from "../lib/messages/translate";
import type { PresentedReport } from "./monthly-report";

export function escapeHtml(str: string): string {
  const sanitized = str
    .replace(/\bon[a-z]+\s*=\s*(?:'[^']*'|"[^"]*"|[^\s>]+)/gi, "")
    .replace(/javascript\s*:/gi, "nojavascript:");

  return sanitized
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

type PrintableReport = Pick<PresentedReport, "response_text"> & Partial<PresentedReport>;

/** A report as a page to print or share, in the reader's language: the month's figures, then the text written about them. */
export function wrapReportAsPrintableHtml(
  report: PrintableReport,
  month: string,
  userName?: string,
  language: AppLanguage = "ar",
): string {
  const money = (value: number) => escapeHtml(language === "en" ? `EGP ${value.toLocaleString("en-US")}` : `${value.toLocaleString("en-US")} ج.م`);
  const text = escapeHtml(String(report.response_text || "")).replace(/\n/g, "<br/>");
  const safeMonth = escapeHtml(String(month || ""));
  const header = `${escapeHtml(translateText("تقرير الشهر من SmartSpend Pro", language))} — ${safeMonth}`;
  const { figures, written } = report;
  const totals = figures
    ? `<table class="figures"><tr><th>${escapeHtml(translateText("المصروف", language))}</th><th>${escapeHtml(translateText("الدخل", language))}</th><th>${escapeHtml(translateText("الصافي", language))}</th></tr>
<tr><td>${money(figures.totalExpense)}</td><td>${money(figures.totalIncome)}</td><td>${money(figures.netFlow)}</td></tr></table>`
    : "";
  const rows = (report.data_table ?? [])
    .map((row) => `<tr><td>${escapeHtml(translateLabel(row.category, language))}</td><td>${money(row.amount)}</td><td>${escapeHtml(String(row.percent))}%</td></tr>`)
    .join("");
  const table = rows ? `<table>${rows}</table>` : "";
  const note = written
    ? `<p class="meta">${escapeHtml(translateText(written.changed ? `التحليل اتكتب يوم ${written.day}، وسجلاتك اتغيرت بعده. الأرقام اللي فوق هي الحالية.` : `التحليل اتكتب يوم ${written.day}.`, language))}</p>`
    : "";
  const alerts = Array.isArray(report.alerts)
    ? (report.alerts as unknown[]).map((alert) => `<li>${escapeHtml(String(alert ?? ""))}</li>`).join("")
    : "";
  const [direction, side] = language === "en" ? ["ltr", "left"] : ["rtl", "right"];

  return `<!DOCTYPE html><html lang="${language}" dir="${direction}"><head><meta charset="utf-8"/>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';"/>
<title>${header}</title>
<style>
body{font-family:Segoe UI,Tahoma,sans-serif;max-width:720px;margin:24px auto;padding:24px;color:#111}
.header{border-bottom:3px solid #f59e0b;padding-bottom:12px;margin-bottom:20px}
.header h1{font-size:1.35rem;margin:0}
.meta{color:#666;font-size:.9rem}
.content{line-height:1.75;font-size:1rem}
table{width:100%;border-collapse:collapse;margin:16px 0}
th,td{text-align:${side};padding:6px 8px;border-bottom:1px solid #e5e7eb}
.figures td{font-weight:700;font-size:1.1rem}
.alerts{background:#fff7ed;border-${side}:4px solid #f59e0b;padding:12px 16px;margin:20px 0}
.footer{margin-top:32px;padding-top:12px;border-top:1px solid #e5e7eb;font-size:.85rem;color:#666}
@media print{body{margin:0}}
</style></head><body>
<div class="header"><h1>${header}</h1>
${userName ? `<p class="meta">${escapeHtml(userName)}</p>` : ""}</div>
${totals}${table}${alerts ? `<div class="alerts"><strong>${escapeHtml(translateText("تنبيهات", language))}</strong><ul>${alerts}</ul></div>` : ""}
<div class="content">${text}</div>${note}
<div class="footer">SmartSpend</div></body></html>`;
}
