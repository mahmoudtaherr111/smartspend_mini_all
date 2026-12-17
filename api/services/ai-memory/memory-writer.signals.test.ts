import { extractSemanticMemories } from "./memory-writer";

describe("AI memory writer semantic signals", () => {
  it("captures preferences and constraints as embeddable memories without an LLM", () => {
    const memories = extractSemanticMemories([
      { role: "user", content: "انا بحب القهوة بس بكره الدليفري ومش عايز اصرف عليه كتير" },
      { role: "user", content: "خلي حد اقصي للاكل 2000 جنيه الشهر ده وما تنفذش اي هدف غير لما اكد" },
    ]);

    expect(memories).toHaveLength(2);
    expect(memories[0]).toMatchObject({
      type: "preference",
      metadata: expect.objectContaining({ reason: "preference_signal" }),
    });
    expect(memories[1]).toMatchObject({
      type: "plan",
      metadata: expect.objectContaining({ reason: "commitment_or_constraint_signal" }),
    });
  });

  it("remembers important product-help friction so later site-guide followups can use memory search", () => {
    const memories = extractSemanticMemories([
      { role: "user", content: "ازاي اربط الفيزا بالرسائل SMS عشان المصاريف تتسجل تلقائي؟" },
    ]);

    expect(memories).toHaveLength(1);
    expect(memories[0]).toMatchObject({
      type: "fact",
      importance: 52,
      metadata: expect.objectContaining({ reason: "site_help_interest_signal" }),
    });
    expect(memories[0].content).toContain("SMS");
  });

  it("does not store recall/advice prompts as long-term semantic memories", () => {
    const memories = extractSemanticMemories([
      {
        role: "user",
        content: "اعمل لي خطة أقلل مصاريف القهوة عشان أنام أحسن وافتكر اللي اتكلمنا عنه قبل كده",
      },
      {
        role: "user",
        content: "اعمل لي خطة أقلل القهوة والنوم وافتكر اللي اتفقنا عليه قبل كده",
      },
    ]);

    expect(memories).toHaveLength(0);
  });

  it("keeps neither the user's questions and requests nor «بكره» (tomorrow) as a dislike", () => {
    const memories = extractSemanticMemories([
      { role: "user", content: "هو أنا لو عاوز اوفر 300 جنيه كل شهر اعمل اي ؟" },
      { role: "user", content: "عايز اشتري ايفون ب 55 الف، اقدر امتى؟" },
      { role: "user", content: "خلاص اعملي خطة احوش للموبايل" },
      { role: "user", content: "لا قصدي نلغي اشتراك كلود بكره" },
      { role: "user", content: "المهم انتا عامل اي" },
    ]);
    expect(memories).toHaveLength(0);
  });

  it("keeps what a question about linking says about the user, not the question", () => {
    const [memory] = extractSemanticMemories([{ role: "user", content: "هو أنا اقدر اربط الرنامج دا ب sms ولو اقدر ف ازاي" }]);
    expect(memory.content).toBe("سأل إزاي يربط رسايل البنك (SMS) بالتطبيق.");
  });

  it("still keeps a statement the user asks it to remember", () => {
    const memories = extractSemanticMemories([{ role: "user", content: "افتكر اني بحب اشرب قهوة كل يوم الصبح" }]);
    expect(memories).toHaveLength(1);
    expect(memories[0].type).toBe("preference");
  });
});
