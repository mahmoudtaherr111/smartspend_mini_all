import { describe, expect, it } from "vitest";
import { pickStarters } from "../starters/pick";
import { rich } from "../starters/test-kit";
import { questionButtons, suggestedIn, wordsOfButton } from "./whatsapp-buttons";

describe("the next questions as WhatsApp buttons", () => {
  const ctx = rich();

  it("shows a short title and brings the whole question back when tapped", () => {
    for (const language of ["ar", "en"] as const) {
      const questions = pickStarters(ctx, language, { usedToday: [] }).map((starter) => starter.prompt);
      const buttons = questionButtons(questions, ctx, language);
      expect(buttons).toHaveLength(3);
      buttons.forEach((button, index) => {
        expect(button.title.length).toBeLessThanOrEqual(20);
        expect(wordsOfButton(button.id)).toBe(questions[index]);
      });
    }
  });

  it("keeps a short reply as it is and leaves out what does not fit", () => {
    expect(questionButtons(["آه، يلا", "سؤال طويل جداً محدش كتب له شكل قصير يتحط في زرار"], ctx, "ar")).toEqual([{ id: "say:آه، يلا", title: "آه، يلا" }]);
  });

  it("leaves the other buttons alone, and finds the questions among an answer's cards", () => {
    expect(wordsOfButton("undo:5:501")).toBeNull();
    expect(wordsOfButton("say:")).toBeNull();
    expect(wordsOfButton(null)).toBeNull();
    expect(suggestedIn([{ kind: "chart", chart: "bar", title: "x", points: [] }, { kind: "quick_replies", replies: ["أ", "ب"] }])).toEqual(["أ", "ب"]);
  });
});
