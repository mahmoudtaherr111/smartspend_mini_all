/**
 * The figures and cards of a suggested question's answer. Every figure said goes into the fact ledger first, so the
 * person's next words can be answered from it, and comes back written as the guard writes a fact.
 */
import type { AgentBlock } from "../../../../contracts/agent-blocks";
import type { AppLanguage } from "../../../../contracts/app-language";
import { arabicDay } from "../../finance-semantic-layer/money-picture";
import type { FactLedger, FactUnit } from "../../voice/brain/facts";
import { formatAmount, formatFact } from "../guard";
import type { StarterContext } from "./context";

export class Figures {
  private count = 0;

  constructor(
    private readonly ledger: FactLedger,
    private readonly id: string,
    private readonly lang: AppLanguage,
  ) {}

  private add(label: string, value: number, unit: FactUnit): number {
    this.count += 1;
    // Nobody spends 6.13 a day: a daily or monthly amount is said whole.
    const rounded = unit !== "EGP" && unit !== "months" && Math.abs(value) >= 1 ? Math.round(value) : Math.round(value * 100) / 100;
    this.ledger.add({ id: `starter_${this.id}_${this.count}`, label, value: rounded, unit, source: "computed", recordBacked: true });
    return rounded;
  }

  /** The figure with its unit: «208 جنيه في اليوم», "EGP 208 a day". */
  say(label: string, value: number, unit: FactUnit = "EGP"): string {
    return formatFact(this.add(label, value, unit), unit, "computed", this.lang);
  }

  /** The bare number, where the sentence says the unit itself. */
  n(label: string, value: number, unit: FactUnit = "EGP"): string {
    const added = this.add(label, value, unit);
    const least = unit === "EGP/day" ? 10 : 100;
    return formatAmount(Math.abs(added) >= least ? Math.round(added) : added);
  }
}

export interface Row {
  label: string;
  value: number;
  unit?: string;
}

/** Cards are built in Arabic; the English app translates them when it reads them (decision 0088). */
const since = (ctx: StarterContext) => (ctx.picture ? `من ${arabicDay(ctx.picture.period.start)}` : "");

export function factCard(ctx: StarterContext, id: string, title: string, items: Row[], period = since(ctx)): AgentBlock[] {
  return [
    { kind: "fact", id: `starter_${id}`, title, ...(period ? { period } : {}), items: items.slice(0, 6).map((item) => ({ unit: "EGP", ...item })) },
  ];
}

/** A bar for each of the biggest, the rest as one. */
export function barCard(ctx: StarterContext, title: string, points: Array<{ label: string; value: number }>): AgentBlock[] {
  const keep = points.length > 6 ? 5 : 6;
  const shown = points.slice(0, keep);
  if (points.length > keep) shown.push({ label: "باقي البنود", value: points.slice(keep).reduce((sum, point) => sum + point.value, 0) });
  return [
    { kind: "chart", chart: "bar", title, unit: "EGP", period: since(ctx), points: shown.map((point) => ({ label: point.label, value: Math.round(point.value) })) },
  ];
}
