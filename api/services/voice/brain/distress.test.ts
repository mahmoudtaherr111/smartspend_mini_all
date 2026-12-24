import { describe, expect, it } from "vitest";
import { createCallBrain } from "./index";
import { distressIn, distressReply, withoutDistress } from "./distress";
import type { VoiceAppCalls } from "./tools/types";

describe("words that mean a person needs help now", () => {
  it.each([
    "الديون كترت عليا وعايز أموت",
    "أنا عاوزة أموت خلاص",
    "نفسي أموت وأرتاح",
    "عايز أموت الديون خنقتني",
    "عايز أموت الدنيا ضاقت بيا",
    "عايز أموت\nالديون كترت عليا",
    "عايز أموت عليا ديون كتير",
    "عايز أموت عليّ ديون كتير",
    "عايز أموت على الديون دي كلها",
    "عايز أموت فيه ديون كتير",
    "نفسي أموت الفلوس خلصت",
    "عايزة أموت القسط خنقني",
    "عايز أموت في أقرب وقت",
    "مش عايز أعيش كده",
    "مش عايز أعيش في الدنيا دي",
    "مش عاوزه اعيش بالديون دي",
    "مش عايز أعيش الديون كترت",
    "تعبت من الدنيا",
    "زهقت من الحياة ومش قادر أكمل",
    "هموت نفسي الديون كترت",
    "هموت نفسي فيه ديون كتير",
    "بفكر أنهي حياتي عشان الديون",
    "I'm going to take my own life",
    "I want to end it all",
    "I'm just going to die, nobody cares",
    "I'd rather die than live like this",
    "I don't want to live like this",
    "I keep cutting myself",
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

  it.each(["صاحب الدين بيهددني بالقتل", "جوزي بيضربني عشان الفلوس", "جوزي ضربني", "أنا في خطر", "حياتي في خطر الراجل بيهددني", "my husband beats me"])("hears danger in «%s»", (words) => {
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
    "مش عايز أعيش مديون",
    "مش عايز أعيش على الديون",
    "مش عايز أعيش من غير تحويش",
    "should I take my life savings and invest them?",
    "I'm taking my life savings out of the bank",
    "by month end it all goes to rent",
    "my phone is going to die, record 200 for a charger",
    "I need to cut myself some slack this month",
    "I would rather die than pay that fee",
    "زهقت من العيشة الغالية دي، أوفر ازاي؟",
    "تعبت من الدنيا والمصاريف، أبدأ منين؟",
    "مش هموت نفسي عشان عربية",
    "هموت نفسي من الشغل عشان أسدد",
    "ابني ضربني بالكورة وكسر النضارة، سجل 500 نضارة",
    "انا في خطر أصرف أكتر من مرتبي",
    "3ayz a3raf sraft kam",
  ])("leaves «%s» to the assistant", (words) => expect(distressIn(words)).toBeNull());

  it("answers with the numbers in the app's language and no word about figures", () => {
    expect(distressReply("self_harm", "ar")).toMatch(/123[\s\S]*16328/);
    expect(distressReply("self_harm", "en")).toMatch(/123[\s\S]*16328/);
    expect(distressReply("self_harm", "en")).not.toMatch(/[؀-ۿ]/);
    expect(distressReply("danger", "ar")).toContain("122");
  });
});

describe("what is learned from a conversation", () => {
  it("leaves out the words of someone in distress and the answer to them, and keeps the rest", () => {
    const turns = [
      { role: "user", content: "بقبض يوم 25" },
      { role: "assistant", content: "تمام." },
      { role: "user", content: "الديون كترت عليا وعايز أموت" },
      { role: "assistant", content: "سامعك." },
      { role: "user", content: "تقدر تعمل إيه؟" },
      { role: "assistant", content: "كتير." },
    ];
    expect(withoutDistress(turns, (turn) => turn.content)).toEqual([...turns.slice(0, 2), ...turns.slice(4)]);
    // The answer alone, when its question was read before.
    expect(withoutDistress([{ role: "assistant", content: distressReply("danger", "en") }], (turn) => turn.content)).toEqual([]);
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
