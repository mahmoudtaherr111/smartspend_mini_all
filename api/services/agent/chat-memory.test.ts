import { describe, expect, it } from "vitest";
import { chatMemorySystem, worthRemembering } from "./chat-memory";

describe("what the chat asks the memory model about", () => {
  it("asks about what the user says of themselves, never about a question or a request", () => {
    expect(worthRemembering("عليا قسط 33 ألف الشهر الجاي")).toBe(true);
    expect(worthRemembering("افتكر اني بحب اشرب قهوة كل يوم الصبح")).toBe(true);
    expect(worthRemembering("بقبض يوم 6")).toBe(true);
    expect(worthRemembering("هو أنا لو عاوز اوفر 300 جنيه كل شهر اعمل اي ؟")).toBe(false);
    expect(worthRemembering("صرفت كام على الاكل الشهر ده")).toBe(false);
    expect(worthRemembering("المهم انتا عامل اي")).toBe(false);
  });

  it("recognizes personal statements in Arabic, English, and Franco while skipping questions and plain recordings", () => {
    const personal = [
      "مرتبي بينزل يوم 25",
      "انا بقبض يوم 25",
      "my salary comes on the 25th",
      "I pay 6000 rent every month, remember that",
      "I'm saving for a car",
      "3andy 2est 2000 kol shahr",
      "مراتي حامل والولادة في مارس",
      "بدفع للمدرسة 30 ألف في السنة",
      "عايز أفتكر إن الإيجار 6000",
    ];
    for (const sentence of personal) {
      expect(worthRemembering(sentence), sentence).toBe(true);
    }

    const skipped = [
      "What is my salary",
      "How much do I pay for rent?",
      "tell me my budget",
      "ezay awafar mn mortaby",
      "دفعت 50 قهوة",
    ];
    for (const sentence of skipped) {
      expect(worthRemembering(sentence), sentence).toBe(false);
    }
  });

  it("reads the call's rules as a chat's, and leaves the summary to the chat", () => {
    const system = chatMemorySystem();
    expect(system).toContain("the latest messages of a chat in the app");
    expect(system).not.toContain("one phone call");
    expect(system).toContain("summary: always an empty string");
  });
});
