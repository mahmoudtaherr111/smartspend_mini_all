import { describe, expect, it } from "vitest";
import { claimsDoneInEnglish } from "../voice/brain/claims";
import { reportSystemPrompt } from "../report-language";
import { switchReply } from "../personas/switch";
import { agentInstructions } from "./instructions";
import { replyLanguage } from "./language";

describe("the language of an answer (decision 0088)", () => {
  it("is the app's, unless the message is plainly Arabic", () => {
    expect(replyLanguage("en", "how much did I spend?")).toBe("en");
    expect(replyLanguage("en", "120")).toBe("en");
    expect(replyLanguage("en", "how much did I spend at كارفور?")).toBe("en");
    expect(replyLanguage("en", "صرفت كام في Carrefour الشهر ده؟")).toBe("ar");
  });

  it("answers an English sentence in English from an Arabic app, and keeps Franco in Arabic", () => {
    for (const text of ["how much did I spend?", "What is my biggest expense this month?", "I want to save 2000 a month. Where do I start?"]) {
      expect(replyLanguage("ar", text), text).toBe("en");
    }
    for (const text of ["3ayz a3raf sraft kam el shahr da", "ana sraft kam fe uber", "Netflix", "uber 120", "hi", "صرفت كام في Carrefour؟", "ok"]) {
      expect(replyLanguage("ar", text), text).toBe("ar");
    }
  });

  it("adds English after the Arabic instructions and changes nothing in them", () => {
    for (const channel of ["chat", "whatsapp"] as const) {
      for (const persona of ["loji", "hazem"] as const) {
        const arabic = agentInstructions(channel, persona);
        const english = agentInstructions(channel, persona, "en");
        expect(agentInstructions(channel, persona, "ar")).toBe(arabic);
        expect(arabic).not.toContain("LANGUAGE: ENGLISH");
        expect(english.startsWith(arabic)).toBe(true);
        expect(english.slice(arabic.length)).toContain("LANGUAGE: ENGLISH");
      }
    }
  });

  it("asks for the report in English only for an app in English", () => {
    expect(reportSystemPrompt("تعليمات", "ar")).toBe("تعليمات");
    expect(reportSystemPrompt("تعليمات", "en")).toMatch(/^تعليمات[\s\S]*in English/);
  });

  it("hands over to the other assistant in the same language", () => {
    expect(switchReply("hazem", "loji", true, "en").text).not.toMatch(/[\u0600-\u06FF]/);
    expect(switchReply("hazem", "loji", true).text).toMatch(/[\u0600-\u06FF]/);
  });
});

describe("a claim that something is done, in English", () => {
  it("is heard when it is one", () => {
    for (const text of ["Recorded.", "Done, it's in your records.", "I've saved it.", "It has been added.", "Your goal is now created."]) expect(claimsDoneInEnglish(text), text).toBe(true);
  });
  it("is not heard in a question, a negative or an ordinary sentence", () => {
    for (const text of ["Shall I record it?", "Nothing is recorded yet.", "It will be saved when you confirm.", "You saved EGP 500 this month.", "I haven't added it."]) expect(claimsDoneInEnglish(text), text).toBe(false);
  });
});
