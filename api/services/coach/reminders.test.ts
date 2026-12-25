import { describe, expect, it } from "vitest";
import type { CommitmentRow } from "./commitments";
import { parseBusinessInstant } from "../../lib/app-time";
import { translateNotice } from "../../lib/messages/translate";
import { nextReminderMoment, reminderText, remindersDue, stageDays } from "./reminders";
import type { Occurrence } from "./schedule";

const row = (over: Partial<CommitmentRow> = {}): CommitmentRow => ({
  id: 1, kind: "installment", direction: "out", title: "قسط التلاجة", amount: "1500.00", recurrence: "monthly", startDay: "2026-11-12",
  endDay: null, certainty: "confirmed", status: "active", provider: null, catalogSlug: null, beneficiaryContactId: null, beneficiaryName: null,
  paymentMethod: null, gam3eyaTurn: null, category: null, subCategory: null, remindDaysBefore: null, remindHour: null, remindersEnabled: true,
  createdDay: "2026-10-01", ...over,
});
const due = (over: Partial<Occurrence> = {}): Occurrence => ({
  cashflowId: 1, title: "قسط التلاجة", kind: "installment", direction: "out", certainty: "confirmed", dueDay: "2026-11-12",
  effectiveDay: "2026-11-12", amount: 1500, paid: 0, remaining: 1500, status: "due", ...over,
});
const defaults = { daysBefore: 3, hour: 10, followups: 2 };

describe("reminder stages", () => {
  it("falls 3 days before by default, on the day, the day after and weekly twice", () => {
    expect(stageDays("2026-11-12", 3, 2)).toEqual([
      { stage: "before", day: "2026-11-09" }, { stage: "due", day: "2026-11-12" }, { stage: "after", day: "2026-11-13" },
      { stage: "week1", day: "2026-11-20" }, { stage: "week2", day: "2026-11-27" },
    ]);
    expect(stageDays("2026-11-12", 0, 0).map((item) => item.stage)).toEqual(["due", "after"]);
  });

  it("reminds once its day and hour have come, and follows the commitment's own days and hour", () => {
    expect(remindersDue([row()], [due()], { day: "2026-11-09", hour: 9 }, defaults)).toEqual([]);
    expect(remindersDue([row()], [due()], { day: "2026-11-09", hour: 10 }, defaults).map((item) => item.stage)).toEqual(["before"]);
    const own = row({ remindDaysBefore: 10, remindHour: 8 });
    expect(remindersDue([own], [due()], { day: "2026-11-02", hour: 8 }, defaults).map((item) => item.stage)).toEqual(["before"]);
  });

  it("never reminds a paid, skipped or undated date, nor a commitment with reminders off", () => {
    const now = { day: "2026-11-12", hour: 11 };
    expect(remindersDue([row()], [due({ status: "paid", remaining: 0 })], now, defaults)).toEqual([]);
    expect(remindersDue([row()], [due({ status: "skipped" })], now, defaults)).toEqual([]);
    expect(remindersDue([row()], [due({ undated: true })], now, defaults)).toEqual([]);
    expect(remindersDue([row({ remindersEnabled: false })], [due()], now, defaults)).toEqual([]);
    expect(remindersDue([row()], [due({ effectiveDay: "2026-11-15" })], now, defaults).map((item) => item.stage)).toEqual(["before"]);
  });

  it("writes one notification for several dates at once, and names one date with its amount", () => {
    const fridge = { row: row(), occurrence: due(), stage: "due" as const };
    const netflix = { row: row({ id: 2, title: "نتفليكس" }), occurrence: due({ cashflowId: 2, title: "نتفليكس", remaining: 240 }), stage: "due" as const };
    expect(reminderText([fridge, netflix])).toEqual({ title: "عليك 2 حاجات النهارده", body: "عليك: قسط التلاجة، نتفليكس · 1,740 ج.م." });
    expect(reminderText([fridge])).toEqual({ title: "ميعاد قسط التلاجة النهارده", body: "1,500 ج.م · لو دفعته دوس «دفعته»." });
    // Taken from the card on its own: the person only needs money there, or to cancel in time.
    const auto = { row: row({ id: 2, title: "نتفليكس", paymentMethod: "card" }), occurrence: due({ cashflowId: 2, title: "نتفليكس", remaining: 240 }), stage: "before" as const };
    expect(reminderText([auto]).title).toBe("نتفليكس هيتخصم قريب");
    expect(reminderText([auto]).body).toContain("اتأكد إن في رصيد كفاية");
  });

  it("never adds money to receive to money to pay", () => {
    const rent = { row: row({ title: "الإيجار" }), occurrence: due({ remaining: 4000 }), stage: "due" as const };
    const salary = { row: row({ id: 2, title: "المرتب", direction: "in" }), occurrence: due({ cashflowId: 2, direction: "in", remaining: 15000 }), stage: "due" as const };
    const bonus = { ...salary, row: row({ id: 3, title: "المكافأة", direction: "in" }) };
    expect(reminderText([rent, salary])).toEqual({ title: "مواعيدك النهارده", body: "عليك: الإيجار · 4,000 ج.م. ليك: المرتب · 15,000 ج.م." });
    expect(reminderText([salary, bonus])).toEqual({ title: "ليك 2 مبالغ النهارده", body: "ليك: المرتب، المكافأة · 30,000 ج.م." });
    expect(reminderText([{ ...rent, stage: "before" }, { ...salary, stage: "before" }]).title).toBe("عندك 2 مواعيد");
    expect(translateNotice(reminderText([rent, salary]), "en")).toEqual({ title: "Due today", body: expect.stringMatching(/^To pay: .* · EGP 4,000\. Coming in: .* · EGP 15,000\.$/) });
  });

  it("reaches an app in English whole, whatever the dates are", () => {
    const item = (title: string, direction: "in" | "out", remaining: number | null, stage: "before" | "due" = "due") =>
      ({ row: row({ title, direction }), occurrence: due({ title, direction, remaining }), stage });
    const english = (...items: ReturnType<typeof item>[]) => translateNotice(reminderText(items), "en");
    expect(english(item("Netflix", "out", 240), item("Gym", "out", 500))).toEqual({ title: "You have 2 things due today", body: "To pay: Netflix, Gym · EGP 740." });
    expect(english(item("Salary", "in", 100), item("Bonus", "in", 50))).toEqual({ title: "You have 2 payments coming in today", body: "Coming in: Salary, Bonus · EGP 150." });
    // Amounts that vary: the names alone.
    expect(english(item("Water", "out", null, "before"), item("Power", "out", null))).toEqual({ title: "You have 2 payments coming up", body: "To pay: Water, Power." });
    expect(english(item("Salary", "in", null, "before"), item("Bonus", "in", null))).toEqual({ title: "You have 2 payments that haven't come in yet", body: "Coming in: Salary, Bonus." });
    expect(english(item("Netflix", "out", 240), item("Gym", "out", 500), item("Salary", "in", 100))).toEqual({ title: "Due today", body: "To pay: Netflix, Gym · EGP 740. Coming in: Salary · EGP 100." });
  });

  it("looks at a commitment again at its next stage, whatever was paid, and within a month when none is near", () => {
    const now = { day: "2026-11-12", hour: 10 };
    expect(nextReminderMoment(row(), ["2026-11-12", "2026-12-12"], now, defaults)).toEqual(parseBusinessInstant("2026-11-13T10:00"));
    expect(nextReminderMoment(row({ remindHour: 18 }), ["2026-11-12"], now, defaults)).toEqual(parseBusinessInstant("2026-11-12T18:00"));
    expect(nextReminderMoment(row(), [], now, defaults)).toEqual(parseBusinessInstant("2026-12-12T10:00"));
  });
});
