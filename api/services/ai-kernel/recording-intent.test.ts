import { describe, expect, it } from "vitest";
import {
  explicitRecordingSentence, isOwnRecordedNarration, isPaidCommitmentNarration, isRecordingClarificationReply, splitRecordingQuestion,
} from "./recording-intent";

describe("chat recording intent", () => {
  it.each([
    "صرفت ٣٥ جنيه ع الفطار",
    "امبارح انا دفعت ١٥٠ للنت واشتريت عيش",
    "حولت ٥٠٠ من البنك للمحفظة",
    "دفعت ٨٠ للتاكسي وجبت دوا مش فاكر بكام",
    "ركبت تاكسي بـ٨٠ واشتريت دوا مش فاكرة كان بكام",
  ])("recognizes a completed narration: %s", (text) => {
    expect(isOwnRecordedNarration(text)).toBe(true);
  });

  it.each([
    "صرفت كام النهارده؟",
    "دفعت ٥٠ جنيه صح",
    "دفعت 100 عشان كنت ناوي اشتري جزم",
    "دفعت ماما ١٠٠ جنيه",
    "دفعت ١٠٠؟",
    "دفعت ١٠٠ وقاللي خليها ٥٠",
    "انا مادفعتش ١٠٠",
    "لو دفعت ١٠٠ ممكن يتسجل؟",
    "هدفع مية",
    "فاكر دفعت امبارح ١٠٠؟",
    "دفعت ٥٠ وقولي صرفت كام",
    "لو ركبت تاكسي بـ٨٠",
    "ركبت تاكسي ببلاش",
    "دفعت ٨٠ للتاكسي ومش فاكر بكام صرفت النهارده؟",
  ])("keeps references out of automatic recording: %s", (text) => {
    expect(isOwnRecordedNarration(text)).toBe(false);
  });

  it("extracts an explicit recording for review, excluding a question about recording", () => {
    expect(explicitRecordingSentence("سجل مصروف ٥٠ جنيه للنت")).toBe("مصروف ٥٠ جنيه للنت");
    expect(explicitRecordingSentence("إزاي أسجل مصروف ٥٠ جنيه للنت؟")).toBeNull();
  });

  it("splits only a completed narration with a clearly delimited question", () => {
    expect(splitRecordingQuestion("دفعت ٥٠ للفطار، وقولي صرفت كام النهارده؟")).toEqual({
      sentence: "دفعت ٥٠ للفطار", question: "قولي صرفت كام النهارده؟",
    });
    expect(splitRecordingQuestion("دفعت ٥٠ للفطار وصرفت كام النهارده؟")).toEqual({
      sentence: "دفعت ٥٠ للفطار", question: "صرفت كام النهارده؟",
    });
    expect(splitRecordingQuestion("لو دفعت ٥٠ للفطار، قولي صرفت كام النهارده؟")).toBeNull();
  });

  it("accepts a direct detail and keeps other chat turns out of the pending write", () => {
    const question = "«اشتريت عيش» كان بكام؟";
    expect(isRecordingClarificationReply("٥٠ جنيه", question)).toBe(true);
    expect(isRecordingClarificationReply("تلاتين جنيه", question)).toBe(true);
    expect(isRecordingClarificationReply("صرفت كام النهارده؟", question)).toBe(false);
    expect(isRecordingClarificationReply("تمام", question)).toBe(false);
    expect(isRecordingClarificationReply("احفظ", question)).toBe(false);
    expect(isRecordingClarificationReply("احفظ", "لو التفاصيل صح اكتب «احفظ»")).toBe(true);
  });

  it("checks that a named amount answers the open item and asks for a full corrected statement when needed", () => {
    expect(isRecordingClarificationReply("الدوا كان ١٢٠", "«جبت دوا مش فاكر بكام» كان بكام؟")).toBe(true);
    expect(isRecordingClarificationReply("الدوا كان ١٢٠", "«دفعت تاكسي» كان بكام؟")).toBe(false);
    expect(isRecordingClarificationReply("١٢٠", "اكتب العملية كاملة بالمبلغ الفعلي.")).toBe(false);
    expect(isRecordingClarificationReply("دفعت ١٢٠ للدوا", "اكتب العملية كاملة بالمبلغ الفعلي.")).toBe(true);
  });
});

describe("a commitment said to be paid, the passive way too", () => {
  it.each(["اشتراك شاهد اتدفع", "نتفليكس اتجدد", "اتخصم مني شاهد", "دفعت نتفليكس"])("«%s» is a payment", (text) => {
    expect(isPaidCommitmentNarration(text)).toBe(true);
  });
  it.each(["هل اشتراك شاهد اتدفع؟", "اشتراك شاهد ماتدفعش", "قولي نتفليكس اتجدد امتي"])("«%s» is not", (text) => {
    expect(isPaidCommitmentNarration(text)).toBe(false);
  });
});
