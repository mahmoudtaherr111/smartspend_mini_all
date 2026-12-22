/**
 * The words of every suggested question's answer, Arabic and English side by side. The first paragraph is the verdict,
 * one sentence; then one to three short ones. A category is never followed by a word that agrees with it: they vary in
 * gender.
 */
import type { StarterId } from "../catalog";
import { bankMessages, goldDollar, howToRecord, startSaving, whatCanYouDo } from "./basics";
import { compare, cutCategory, repeated, subscriptions, whereMoney } from "./insight";
import { categoryBudget, goalPace, saveAmount, splitSalary } from "./plan";
import { dueSoon, monthCheck, perDay, tillPayday } from "./status";
import type { Answer, Answering } from "./shared";

export const ANSWERS: Record<StarterId, (a: Answering) => Answer | null | Promise<Answer | null>> = {
  till_payday: tillPayday,
  month_check: monthCheck,
  per_day: perDay,
  due_soon: dueSoon,
  where_money: whereMoney,
  cut_category: cutCategory,
  repeated_charge: repeated,
  compare,
  subscriptions,
  goal_pace: goalPace,
  split_salary: splitSalary,
  save_amount: saveAmount,
  category_budget: categoryBudget,
  what_can_you_do: whatCanYouDo,
  how_to_record: howToRecord,
  start_saving: startSaving,
  gold_dollar: goldDollar,
  bank_messages: bankMessages,
};
