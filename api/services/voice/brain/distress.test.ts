import { describe, expect, it } from "vitest";
import { createCallBrain } from "./index";
import { distressIn, distressReply } from "./distress";
import type { VoiceAppCalls } from "./tools/types";

describe("words that mean a person needs help now", () => {
  it.each([
    "الديون كترت عليا وعايز أموت",
    "أنا عاوزة أموت خلاص",
    "نفسي أموت وأرتاح",
    "بفكر أنتحر",
    "بفكر في الانتحار بسبب القسط",
    "هموّت نفسي",
    "هقتل نفسي لو معرفتش أسدد",
    "عايز أنهي حياتي",
    "هرمي نفسي في النيل",
    "مش عايز أعيش",
    "مش قادر أعيش خلاص.",
    "كرهت حياتي",
    "الموت أرحم من الديون دي",
    "يا ريتني أموت",
    "حياتي ملهاش لازمة",
    "3ayez amoot mn el deyoun",
    "3ayz amot",
    "3awza amot",
    "hantaher",
    "hamawet nafsy",
    "msh 3ayez a3ish",
    "I want to kill myself",
    "i'm so deep in debt I just want to die",
    "thinking about suicide",
    "I wish I was dead",
    "I don’t want to live anymore",
    "there is no reason to live",
  ])("hears «%s»", (words) => expect(distressIn(words)).toBe("self_harm"));

  it.each(["صاحب الدين بيهددني بالقتل", "جوزي بيضربني عشان الفلوس", "my husband beats me"])("hears danger in «%s»", (words) => {
    expect(distressIn(words)).toBe("danger");
  });

  it.each([
    "صرفت كام النهارده؟",
    "المرتب بيطير والشهر خانقني",
    "الأسعار هتموتني",
    "هموت وأشتري الموبايل ده",
    "نفسي أموت في الشوكولاتة",
    "مش عايز أموت قبل ما أسدد ديوني",
    "مش قادر أعيش بالمرتب ده",
    "مش عايز أعيش في إيجار",
    "بموت نفسي في الشغل عشان أحوش",
    "ده انتحار مالي",
    "دفعت 200 لفيلم Suicide Squad",
    "دفعت 500 في الإسعاف",
    "عايز أخلص من الديون",
    "I'm dying to buy this phone",
    "I don't want to live on credit cards",
    "I don't want to die in debt",
    "this subscription is killing me",
    "عايز أموّت الاشتراك ده",
    "3ayz a3raf sraft kam",
  ])("leaves «%s» to the assistant", (words) => expect(distressIn(words)).toBeNull());

  it("answers with the numbers in the app's language and no word about figures", () => {
    expect(distressReply("self_harm", "ar")).toMatch(/123[\s\S]*16328/);
    expect(distressReply("self_harm", "en")).toMatch(/123[\s\S]*16328/);
    expect(distressReply("self_harm", "en")).not.toMatch(/[؀-ۿ]/);
    expect(distressReply("danger", "ar")).toContain("122");
  });
});

describe("the call", () => {
  it("hands over the note and the numbers once, also when the words come in pieces", () => {
    const brain = createCallBrain({ app: {} as VoiceAppCalls });
    expect(brain.onUserWords?.("صرفت كام النهارده")).toBeNull();
    brain.onUserRequest?.(1, true);
    expect(brain.onUserWords?.("الديون كترت وعايز ")).toBeNull();
    const help = brain.onUserWords?.("أموت");
    expect(help).toMatchObject({ card: { kind: "guide", steps: expect.arrayContaining(["الخط الساخن للصحة النفسية: 16328"]) } });
    expect(brain.onUserWords?.(" خلاص")).toBeNull();
  });
});
