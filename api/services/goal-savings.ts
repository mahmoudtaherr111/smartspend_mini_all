/** What a person has put aside toward each goal, and what is still to put aside each month to make its date. */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../queries/connection";
import { goalContributions } from "../../db/schema";
import { businessDateKey } from "../lib/app-time";

export interface GoalFigures {
  savedAmount: number;
  /** Null without a target. */
  remainingAmount: number | null;
  /** To reach the target by its date; null without a target or a date ahead, or once the target is reached. */
  monthlyNeeded: number | null;
}

export function goalFigures(
  goal: { targetAmount: string | number | null; targetDate: Date | null },
  savedAmount: number,
  today: string = businessDateKey(),
): GoalFigures {
  const target = goal.targetAmount === null ? 0 : Number(goal.targetAmount);
  if (!(target > 0)) return { savedAmount, remainingAmount: null, monthlyNeeded: null };
  const remainingAmount = Math.max(0, Math.round((target - savedAmount) * 100) / 100);
  const due = goal.targetDate ? businessDateKey(goal.targetDate) : null;
  if (!due || due < today || remainingAmount === 0) return { savedAmount, remainingAmount, monthlyNeeded: null };
  const [year, month, day] = today.split("-").map(Number);
  const [dueYear, dueMonth, dueDay] = due.split("-").map(Number);
  // Whole months left, a started one counting as a month.
  const months = Math.max(1, (dueYear! - year!) * 12 + (dueMonth! - month!) + (dueDay! > day! ? 1 : 0));
  return { savedAmount, remainingAmount, monthlyNeeded: Math.ceil(remainingAmount / months) };
}

/** The total saved per goal id, for the goals of one person. */
export async function savedByGoal(userId: number, userType: string, goalIds: number[]): Promise<Map<number, number>> {
  if (goalIds.length === 0) return new Map();
  const rows = await db
    .select({ goalId: goalContributions.goalId, total: sql<string>`SUM(${goalContributions.amount})` })
    .from(goalContributions)
    .where(
      and(
        eq(goalContributions.userId, userId),
        eq(goalContributions.userType, userType),
        inArray(goalContributions.goalId, goalIds),
      ),
    )
    .groupBy(goalContributions.goalId);
  return new Map(rows.map((row) => [row.goalId, Number(row.total)]));
}
