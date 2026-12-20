import { describe, expect, it } from "vitest";
import { buildInstruction, openingNote } from "../voice/brain/instructions";
import { callPersonaBlock, personaForVoiceGender, textPersonaBlock } from "./index";
import { pickPersona, readPersonaSettings } from "./choice";
import { agentInstructions } from "../agent/instructions";

const snapshot = { firstName: null, title: null, text: "", question: null };

describe("the two assistants (decision 0085)", () => {
  it("replace the old identity and speaking section without making the call's instruction longer than allowed", () => {
    // The replaced part was 1,113 characters; every character is re-read on every model response.
    for (const persona of ["loji", "hazem"] as const) {
      for (const laughter of [true, false]) {
        expect(callPersonaBlock(persona, { laughter }).length).toBeLessThanOrEqual(1_113 + 300);
      }
      const instruction = buildInstruction({ snapshot, persona, noteTag: "#abc123" });
      expect(instruction.length).toBeLessThan(8_000);
      expect(instruction).not.toMatch(/Smart(?!Spend)/);
      expect(instruction).not.toContain("سمارت");
    }
  });

  it("speak as who they are, keep the read-back example and never read a laugh out as words", () => {
    const loji = callPersonaBlock("loji", { laughter: true });
    const hazem = callPersonaBlock("hazem", { laughter: true });
    expect(loji).toContain("You are Loji (لوجي)");
    expect(loji).toContain("أنا فاهمة");
    expect(hazem).toContain("You are Hazem (حازم)");
    expect(hazem).toContain("أنا فاهم");
    for (const block of [loji, hazem]) {
      expect(block).toContain("never claim to be a person; asked, say plainly «أنا ذكاء اصطناعي»");
      expect(block).toContain("record_draft في نفس الرد، وبعده «أسجّل مية وعشرين فطار؟»، وبعد الموافقة «اتسجلت.»");
      expect(block).toContain("Never speak stage directions");
      // The Arabic word for a laugh was spoken back when the instruction held it.
      expect(block).not.toContain("ضحك");
      expect(block).toContain("شايلين نفس الملف");
      expect(block).toContain("لو حد عاكسك");
      // Asked outright to laugh, three of four voices read the laugh as words: nothing asks for one.
      expect(block).not.toMatch(/ابدئي ردك بضحكة|ابدأ ردك بضحكة/);
    }
  });

  it("drop the line that allows a laugh when the admin turns laughter off", () => {
    expect(callPersonaBlock("loji", { laughter: true })).toContain("laugh softly");
    expect(callPersonaBlock("loji", { laughter: false })).not.toContain("laugh softly");
    expect(callPersonaBlock("hazem", { laughter: true })).toContain("laugh lightly");
    expect(callPersonaBlock("hazem", { laughter: false })).not.toContain("laugh lightly");
  });

  it("name themselves in a resumed call's last lines", () => {
    expect(openingNote(true, [{ role: "assistant", text: "أهلاً" }], "hazem")).toContain("حازم: أهلاً");
  });

  it("carry into the chat and WhatsApp in place of the old name", () => {
    for (const persona of ["loji", "hazem"] as const) {
      const chat = agentInstructions("chat", persona);
      expect(chat.startsWith(textPersonaBlock(persona))).toBe(true);
      expect(chat).not.toContain("سمارت");
      expect(agentInstructions("whatsapp", persona)).toContain("CHANNEL: WhatsApp");
    }
  });
});

describe("which assistant answers", () => {
  const both = readPersonaSettings({});
  it("reads the admin's switches, with the owner's voices when none is set", () => {
    expect(both).toEqual({
      enabled: ["loji", "hazem"],
      voices: { loji: "ar-eg-commercial-9", hazem: "ar-eg-storyteller-8" },
      laughter: true,
    });
    expect(readPersonaSettings({ persona_hazem_enabled: "false", persona_laughter: "false" })).toMatchObject({ enabled: ["loji"], laughter: false });
    // Both off would leave no one to answer: it reads as both on.
    expect(readPersonaSettings({ persona_loji_enabled: "false", persona_hazem_enabled: "false" }).enabled).toEqual(["loji", "hazem"]);
  });

  it("is the one asked for, else the saved one, else Loji, skipping one the admin turned off", () => {
    expect(pickPersona("hazem", "loji", both)).toBe("hazem");
    expect(pickPersona(null, "hazem", both)).toBe("hazem");
    expect(pickPersona(null, null, both)).toBe("loji");
    const onlyHazem = readPersonaSettings({ persona_loji_enabled: "false" });
    expect(pickPersona("loji", "loji", onlyHazem)).toBe("hazem");
  });

  it("follows an old app's voice by its gender", () => {
    expect(personaForVoiceGender("male")).toBe("hazem");
    expect(personaForVoiceGender("female")).toBe("loji");
    expect(personaForVoiceGender("neutral")).toBe("loji");
  });
});

describe("switching assistants by words", () => {
  it("reads a short request for the other one", async () => {
    const { switchRequest, switchReply } = await import("./switch");
    expect(switchRequest("عايز أكلم حازم")).toBe("hazem");
    expect(switchRequest("حوّلني للوجي")).toBe("loji");
    expect(switchRequest("رجعني لحازم لو سمحت")).toBe("hazem");
    expect(switchRequest("هاتلي لوجي")).toBe("loji");
    expect(switchRequest("I want to talk to Hazem")).toBe("hazem");
    // Questions about the other one, speaking to the one there, long sentences and both names are turns.
    expect(switchRequest("حازم قال إيه عن الإيجار؟")).toBeNull();
    expect(switchRequest("خلي بالك يا حازم من الإيجار")).toBeNull();
    expect(switchRequest("أيوه يا لوجي سجلها")).toBeNull();
    expect(switchRequest("عايز أكلم لوجي وحازم")).toBeNull();
    expect(switchRequest("صرفت مية على الأكل النهارده")).toBeNull();
    expect(switchRequest("عايز أكلم حازم عن الإيجار والقسط والفواتير بتاعة الشهر ده كله")).toBeNull();
    expect(switchReply("hazem", "loji", true)).toMatchObject({ persona: "hazem" });
    expect(switchReply("hazem", "loji", false)).toMatchObject({ persona: "loji" });
  });
});
