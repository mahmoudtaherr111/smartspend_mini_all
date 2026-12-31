import { describe, expect, it } from "vitest";
import { decideMatch, learnedPhrase, matchTokens, sayHintOf, type MatchCommitment, type MatchPayment } from "./matcher";

const payment = (over: Partial<MatchPayment>): MatchPayment => ({ id: 1, amount: 5000, text: "", contactId: null, day: "2026-11-02", ...over });
const school = (over: Partial<MatchCommitment> = {}): MatchCommitment => ({
  id: 10, title: "مدرسة محمد", kind: "school", contactId: null, beneficiaryName: "محمد", provider: null, hints: [],
  open: [{ dueDay: "2026-11-01", effectiveDay: "2026-11-01", remaining: 5000 }], ...over,
});
const fridge: MatchCommitment = {
  id: 20, title: "قسط التلاجة", kind: "installment", contactId: null, provider: "فاليو", hints: [],
  open: [
    { dueDay: "2026-11-05", effectiveDay: "2026-11-05", remaining: 1500 },
    { dueDay: "2026-12-05", effectiveDay: "2026-12-05", remaining: 1500 },
  ],
};

describe("decideMatch", () => {
  it("links on its own when one commitment is named and the amount is exactly what is due", () => {
    const decision = decideMatch(payment({ text: "دفعت 5000 جنيه مصاريف مدرسة محمد ابني" }), [school(), fridge]);
    expect(decision).toEqual({ status: "linked", cashflowId: 10, allocations: [{ cashflowId: 10, dueDay: "2026-11-01", amount: 5000 }] });
  });

  it("asks when the amount is not what is due, even with the name", () => {
    const decision = decideMatch(payment({ text: "دفعت قسط مدرسة محمد 3000", amount: 3000 }), [school()]);
    expect(decision).toEqual({ status: "ask", candidates: [{ cashflowId: 10, dueDay: "2026-11-01", amount: 5000 }] });
  });

  it("asks which child when two schools are possible", () => {
    const malak = school({ id: 11, title: "مدرسة ملك", beneficiaryName: "ملك" });
    const decision = decideMatch(payment({ text: "دفعت قسط المدرسة 5000" }), [school(), malak]);
    expect(decision.status).toBe("ask");
    if (decision.status === "ask") expect(decision.candidates.map((c) => c.cashflowId).sort()).toEqual([10, 11]);
  });

  it("stays silent when nothing points at a commitment", () => {
    expect(decideMatch(payment({ text: "قهوة", amount: 50 }), [school(), fridge])).toEqual({ status: "none" });
    expect(decideMatch(payment({ text: "سوبر ماركت", amount: 5000 }), [school()])).toEqual({ status: "none" });
  });

  it("pays two installments when the sentence says two and the amount is both", () => {
    const decision = decideMatch(payment({ text: "دفعت قسطين التلاجة 3000", amount: 3000, day: "2026-11-04" }), [fridge]);
    expect(decision).toEqual({
      status: "linked",
      cashflowId: 20,
      allocations: [
        { cashflowId: 20, dueDay: "2026-11-05", amount: 1500 },
        { cashflowId: 20, dueDay: "2026-12-05", amount: 1500 },
      ],
    });
  });

  it("links a debt repayment by the person and asks about an exact amount with only a bank sender", () => {
    const farida: MatchCommitment = {
      id: 30, title: "سلفة فريدة", kind: "debt", contactId: 7, hints: [],
      open: [{ dueDay: "2026-10-01", effectiveDay: "2026-10-01", remaining: 500, undated: true }],
    };
    expect(decideMatch(payment({ text: "رجعتلي", amount: 500, contactId: 7 }), [farida]).status).toBe("linked");
    const loan: MatchCommitment = {
      id: 40, title: "قرض العربية", kind: "loan", contactId: null, hints: [{ kind: "sender", value: "cib", weight: 2 }],
      open: [{ dueDay: "2026-11-01", effectiveDay: "2026-11-01", remaining: 3200 }],
    };
    expect(decideMatch(payment({ text: "خصم من الحساب", amount: 3200, sender: "cib" }), [loan]).status).toBe("ask");
    const learned = { ...fridge, hints: [{ kind: "phrase", value: "فاليو", weight: 1 }] };
    expect(decideMatch(payment({ text: "دفعت فاليو 1500", amount: 1500, day: "2026-11-04" }), [learned]).status).toBe("linked");
    // An undone phrase no longer counts.
    const undone = { ...fridge, title: "قسط", hints: [{ kind: "phrase", value: "فاليو", weight: 0 }], provider: null };
    expect(decideMatch(payment({ text: "دفعت فاليو 1500", amount: 1500, day: "2026-11-04" }), [undone]).status).toBe("none");
  });

  it("does not link a payment more than ten days before its due date", () => {
    const decision = decideMatch(payment({ text: "قسط التلاجة", amount: 1500, day: "2026-10-20" }), [fridge]);
    expect(decision.status).toBe("none");
  });

  it("does not link on its own when another commitment shows a sign of the payment too", () => {
    // Two valU plans: the provider points at both, so the user picks.
    const tv = { ...fridge, id: 21, title: "قسط التليفزيون", open: [{ dueDay: "2026-11-05", effectiveDay: "2026-11-05", remaining: 1500 }] };
    const decision = decideMatch(payment({ text: "دفعت فاليو 1500", amount: 1500, day: "2026-11-04" }), [fridge, tv]);
    expect(decision.status).toBe("ask");
    // Naming one of them is enough: the other shows no sign.
    expect(decideMatch(payment({ text: "دفعت قسط التلاجة 1500", amount: 1500, day: "2026-11-04" }), [fridge, tv]).status).toBe("linked");
  });
});

describe("a commitment named by the sentence's reading", () => {
  // «دفعت مصاريف يوسف» says no word of the title «مدرسة الأولاد»; the reading names the commitment instead.
  const kids = school({ title: "مدرسة الأولاد", beneficiaryName: null });

  it("asks on the reference alone even when the amount is exact", () => {
    const decision = decideMatch(payment({ text: "دفعت مصاريف يوسف 5000", suggestedCashflowId: 10 }), [kids, fridge]);
    expect(decision).toEqual({ status: "ask", candidates: [{ cashflowId: 10, dueDay: "2026-11-01", amount: 5000 }] });
    expect(decideMatch(payment({ text: "دفعت مصاريف يوسف 5000" }), [kids, fridge])).toEqual({ status: "none" });
  });

  it("ignores a reference without independent evidence when the amount does not fit", () => {
    const decision = decideMatch(payment({ text: "دفعت مصاريف يوسف 3000", amount: 3000, suggestedCashflowId: 10 }), [kids]);
    expect(decision).toEqual({ status: "none" });
  });

  it("does nothing for a reference to a commitment the payment cannot pay", () => {
    // The caller passes only payable commitments; a reference to one it left out names nothing.
    expect(decideMatch(payment({ text: "دفعت مصاريف يوسف 5000", suggestedCashflowId: 99 }), [kids])).toEqual({ status: "none" });
  });

  it("still needs the instalment word for an instalment commitment", () => {
    const without = decideMatch(payment({ text: "دفعت التلاجة 1500", amount: 1500, day: "2026-11-04", suggestedCashflowId: 20 }), [fridge]);
    expect(without.status).not.toBe("linked");
    const withCue = decideMatch(payment({ text: "دفعت قسط 1500", amount: 1500, day: "2026-11-04", suggestedCashflowId: 20 }), [fridge]);
    expect(withCue.status).toBe("ask");
  });

  it("prefers the commitment the payment actually names over the model suggestion", () => {
    const malak = school({ id: 11, title: "مدرسة ملك", beneficiaryName: "ملك" });
    const decision = decideMatch(payment({ text: "دفعت مدرسة ملك 5000", suggestedCashflowId: 10 }), [kids, malak]);
    expect(decision).toMatchObject({ status: "linked", cashflowId: 11 });
  });
});

it("asks when all a bank payment shares with a commitment is the learned bank sender", () => {
  const item = school({ hints: [{ kind: "sender", value: "cib", weight: 3 }] });
  expect(decideMatch(payment({ text: "شراء من متجر", sender: "cib" }), [item])).toMatchObject({ status: "ask" });
  expect(decideMatch(payment({ text: "مدرسة محمد", sender: "cib" }), [item])).toMatchObject({ status: "linked", cashflowId: 10 });
});

describe("tokens", () => {
  it("drops paying verbs, money words and the article, and keeps the names", () => {
    expect(matchTokens("دفعت ٥٠٠٠ جنيه للمدرسة بتاعة محمد")).toEqual(["5000", "مدرسه", "محمد"]);
    expect(matchTokens("فاليو بالتقسيط")).toEqual(["فاليو", "تقسيط"]);
    // The words that name it, not the generic «قسط» or the verbs around it (decision 0065).
    expect(learnedPhrase("دفعت قسط مدرسة محمد 5000 جنيه")).toBe("محمد مدرسه");
    expect(learnedPhrase("جددت اشتراك شاهد 250")).toBe("شاهد");
  });
});

describe("known subscriptions", () => {
  const netflix: MatchCommitment = {
    id: 50, title: "نتفليكس", kind: "subscription", contactId: null, hints: [],
    aliases: ["Netflix", "نتفليكس", "netflix.com"],
    open: [{ dueDay: "2026-11-12", effectiveDay: "2026-11-12", remaining: 240 }],
  };
  it("names Netflix in Arabic, in English, and spelled without its long vowels", () => {
    for (const text of ["دفعت نتفليكس 240", "دفعت نتفلكس 240", "paid netflix 240", "اشتراك Netflix"]) {
      expect(decideMatch(payment({ text, amount: 240, day: "2026-11-12" }), [netflix]).status).toBe("linked");
    }
  });
  it("does not take any word with 'شقة' for the apartment's installment", () => {
    const flat: MatchCommitment = { id: 60, title: "قسط الشقة", kind: "property", contactId: null, hints: [],
      open: [{ dueDay: "2026-11-01", effectiveDay: "2026-11-01", remaining: 30000 }] };
    // Paint for the flat is not its installment: no question either.
    expect(decideMatch(payment({ text: "دهان الشقة", amount: 3000 }), [flat]).status).toBe("none");
    expect(decideMatch(payment({ text: "فرش الشقة", amount: 30000 }), [flat]).status).toBe("ask");
    expect(decideMatch(payment({ text: "دفعت قسط الشقة", amount: 30000 }), [flat]).status).toBe("linked");
  });
});

describe("people and shared words", () => {
  it("links a part of a debt repaid by its very person, never more than is left", () => {
    const farida: MatchCommitment = { id: 30, title: "سلفة فريدة", kind: "debt", contactId: 7, hints: [],
      open: [{ dueDay: "2026-10-01", effectiveDay: "2026-10-01", remaining: 1000, undated: true }] };
    expect(decideMatch(payment({ text: "رجعتلي", amount: 400, contactId: 7 }), [farida])).toEqual({
      status: "linked", cashflowId: 30, allocations: [{ cashflowId: 30, dueDay: "2026-10-01", amount: 400 }],
    });
    expect(decideMatch(payment({ text: "رجعتلي", amount: 1400, contactId: 7 }), [farida]).status).toBe("ask");
  });
  it("spreads a repayment of a debt in installments over them, from the nearest, however early it comes", () => {
    const ahmed: MatchCommitment = { id: 31, title: "سلفة أحمد", kind: "debt", contactId: 7, hints: [],
      open: ["2026-12-05", "2027-01-05", "2027-02-05"].map((day) => ({ dueDay: day, effectiveDay: day, remaining: 1000 })) };
    expect(decideMatch(payment({ text: "سددت أحمد", amount: 1200, contactId: 7, day: "2026-11-04" }), [ahmed])).toEqual({
      status: "linked", cashflowId: 31,
      allocations: [{ cashflowId: 31, dueDay: "2026-12-05", amount: 1000 }, { cashflowId: 31, dueDay: "2027-01-05", amount: 200 }],
    });
    expect(decideMatch(payment({ text: "سددت أحمد", amount: 3000, contactId: 7, day: "2027-02-06" }), [ahmed])).toMatchObject({
      status: "linked", allocations: [{ dueDay: "2027-02-05" }, { dueDay: "2027-01-05" }, { dueDay: "2026-12-05" }],
    });
    expect(decideMatch(payment({ text: "سددت أحمد", amount: 3500, contactId: 7, day: "2026-12-05" }), [ahmed]).status).toBe("ask");
    // Two debts with him: which one is asked.
    expect(decideMatch(payment({ text: "سددت أحمد", amount: 1200, contactId: 7, day: "2026-12-05" }), [ahmed, { ...ahmed, id: 32 }]).status).toBe("ask");
  });
  it("does not let a word two schools share stop naming one of them", () => {
    const malak = school({ id: 11, title: "مدرسة ملك", beneficiaryName: "ملك", open: [{ dueDay: "2026-11-01", effectiveDay: "2026-11-01", remaining: 4000 }] });
    expect(decideMatch(payment({ text: "دفعت 5000 مصاريف مدرسة محمد ابني" }), [school(), malak]).status).toBe("linked");
  });
});

describe("what to say when paying", () => {
  it("puts the installment word first when the name lacks it, so the sentence links", () => {
    expect(sayHintOf("installment", "التلاجة")).toBe("دفعت قسط التلاجة");
    expect(sayHintOf("property", "قسط الشقة")).toBe("دفعت قسط الشقة");
    expect(sayHintOf("subscription", "Netflix")).toBe("دفعت Netflix");
    const fridge: MatchCommitment = { id: 70, title: "التلاجة", kind: "installment", contactId: null, hints: [],
      open: [{ dueDay: "2026-11-05", effectiveDay: "2026-11-05", remaining: 2000 }] };
    expect(decideMatch(payment({ text: `${sayHintOf("installment", "التلاجة")} 2000`, amount: 2000, day: "2026-11-05" }), [fridge]).status).toBe("linked");
  });
});

describe("decideMatch after the 2026-12 commitment fixes", () => {
  const netflix = (over: Partial<MatchCommitment> = {}): MatchCommitment => ({
    id: 50, title: "Netflix", kind: "subscription", contactId: null, hints: [], aliases: ["نتفليكس", "netflix"],
    open: [{ dueDay: "2026-11-03", effectiveDay: "2026-11-03", remaining: 240 }], ...over,
  });

  it("pays the month nearest the payment, not the oldest open one, so a missed month shifts nothing", () => {
    const decision = decideMatch(payment({ text: "NETFLIX.COM", amount: 240, day: "2026-11-03" }), [netflix({
      open: [
        { dueDay: "2026-10-03", effectiveDay: "2026-10-03", remaining: 240 },
        { dueDay: "2026-11-03", effectiveDay: "2026-11-03", remaining: 240 },
      ],
    })]);
    expect(decision).toMatchObject({ status: "linked", allocations: [{ dueDay: "2026-11-03", amount: 240 }] });
  });

  it("pays the oldest open month when none is within ten days: a late payment", () => {
    const decision = decideMatch(payment({ text: "NETFLIX.COM", amount: 240, day: "2026-12-20" }), [netflix({
      open: [{ dueDay: "2026-11-03", effectiveDay: "2026-11-03", remaining: 240 }],
    })]);
    expect(decision).toMatchObject({ status: "linked", allocations: [{ dueDay: "2026-11-03" }] });
  });

  it("links a price that moved by at most 15% and says so, and asks past that", () => {
    const raised = decideMatch(payment({ text: "NETFLIX.COM", amount: 270, day: "2026-11-03" }), [netflix()]);
    expect(raised).toEqual({
      status: "linked", cashflowId: 50, allocations: [{ cashflowId: 50, dueDay: "2026-11-03", amount: 270 }],
      pin: { dueDay: "2026-11-03", amount: 270 }, priceChange: { from: 240, to: 270 },
    });
    expect(decideMatch(payment({ text: "NETFLIX.COM", amount: 216, day: "2026-11-03" }), [netflix()])).toMatchObject({ status: "linked", priceChange: { from: 240, to: 216 } });
    expect(decideMatch(payment({ text: "NETFLIX.COM", amount: 300, day: "2026-11-03" }), [netflix()]).status).toBe("ask");
    // An installment's price does not drift: another amount is a question.
    const loan = { ...fridge, title: "قسط التلاجة" };
    expect(decideMatch(payment({ text: "دفعت قسط التلاجة", amount: 1600, day: "2026-11-05" }), [loan]).status).toBe("ask");
  });

  it("pays a bill that varies with whatever it came to", () => {
    const electricity: MatchCommitment = {
      id: 60, title: "الكهربا", kind: "bill", contactId: null, hints: [],
      open: [{ dueDay: "2026-11-10", effectiveDay: "2026-11-10", remaining: 400, estimated: true }],
    };
    expect(decideMatch(payment({ text: "دفعت الكهربا", amount: 612.5, day: "2026-11-09" }), [electricity])).toEqual({
      status: "linked", cashflowId: 60, allocations: [{ cashflowId: 60, dueDay: "2026-11-10", amount: 612.5 }],
      pin: { dueDay: "2026-11-10", amount: 612.5 },
    });
  });

  it("names rent by the word itself, without the landlord", () => {
    const rent: MatchCommitment = {
      id: 70, title: "إيجار الشقة", kind: "rent", contactId: 9, contactName: "عم سيد", hints: [],
      open: [{ dueDay: "2026-11-01", effectiveDay: "2026-11-01", remaining: 5000 }],
    };
    expect(decideMatch(payment({ text: "دفعت الإيجار", amount: 5000, day: "2026-11-01" }), [rent]).status).toBe("linked");
    expect(decideMatch(payment({ text: "دفعت ايجار البيت", amount: 5000, day: "2026-11-01" }), [rent]).status).toBe("linked");
    expect(decideMatch(payment({ text: "دفعت ايجار عم سيد", amount: 5000, day: "2026-11-01" }), [rent]).status).toBe("linked");
    expect(decideMatch(payment({ text: "دفعت 5000", amount: 5000, day: "2026-11-01" }), [rent]).status).toBe("none");
  });

  it("asks instead of auto-linking when rent names another thing such as a car, shop or pitch", () => {
    const homeRent: MatchCommitment = {
      id: 71, title: "إيجار الشقة", kind: "rent", contactId: 9, contactName: "عم سيد", hints: [],
      open: [{ dueDay: "2026-11-01", effectiveDay: "2026-11-01", remaining: 4000 }],
    };
    for (const text of ["دفعت ايجار العربية في الساحل", "ايجار المحل", "ايجار ملعب الكورة"]) {
      expect(decideMatch(payment({ text, amount: 4000, day: "2026-11-01" }), [homeRent])).toEqual({
        status: "ask",
        candidates: [{ cashflowId: 71, dueDay: "2026-11-01", amount: 4000 }],
      });
      // A different amount with another noun stays silent.
      expect(decideMatch(payment({ text, amount: 250, day: "2026-11-01" }), [homeRent]).status).toBe("none");
    }
    // A shop rent commitment itself still links when the sentence names the shop.
    const shopRent: MatchCommitment = {
      id: 72, title: "إيجار المحل", kind: "rent", contactId: null, hints: [],
      open: [{ dueDay: "2026-11-01", effectiveDay: "2026-11-01", remaining: 4000 }],
    };
    expect(decideMatch(payment({ text: "دفعت إيجار المحل 4000", amount: 4000, day: "2026-11-01" }), [shopRent]).status).toBe("linked");
  });

  it("gates default rent title «إيجار» and «إيجار الشقة» against extra nouns or other landlords", () => {
    const bareRent: MatchCommitment = {
      id: 73, title: "إيجار", kind: "rent", contactId: null, hints: [{ kind: "phrase", value: "ايجار", weight: 2 }],
      open: [{ dueDay: "2026-11-01", effectiveDay: "2026-11-01", remaining: 4000 }],
    };
    for (const text of ["ايجار المحل", "دفعت ايجار العربية في الساحل", "ايجار مكتب", "ايجار ملعب الكورة"]) {
      expect(decideMatch(payment({ text, amount: 4000, day: "2026-11-01" }), [bareRent]).status).toBe("ask");
      expect(decideMatch(payment({ text, amount: 350, day: "2026-11-01" }), [bareRent]).status).toBe("none");
    }
    for (const text of ["دفعت ايجار الشقة", "ايجار الشهر", "دفعت الإيجار"]) {
      expect(decideMatch(payment({ text, amount: 4000, day: "2026-11-01" }), [bareRent]).status).toBe("linked");
    }

    const flatRent: MatchCommitment = {
      id: 74, title: "إيجار الشقة", kind: "rent", contactId: 9, contactName: "عم سيد",
      hints: [{ kind: "phrase", value: "ايجار شقه", weight: 2 }],
      open: [{ dueDay: "2026-11-01", effectiveDay: "2026-11-01", remaining: 4000 }],
    };
    for (const text of ["ايجار شقة الساحل", "ايجار الشقة لعم احمد", "ايجار شقة المكتب"]) {
      expect(decideMatch(payment({ text, amount: 4000, day: "2026-11-01" }), [flatRent]).status).toBe("ask");
      expect(decideMatch(payment({ text, amount: 350, day: "2026-11-01" }), [flatRent]).status).toBe("none");
    }
    for (const text of ["دفعت ايجار الشقة", "ايجار الشهر", "ايجار عم سيد", "دفعت ايجار الشقة لعم سيد"]) {
      expect(decideMatch(payment({ text, amount: 4000, day: "2026-11-01" }), [flatRent]).status).toBe("linked");
    }
  });

  it("does not ask between two plans of one service when the amount tells them apart", () => {
    const basic = netflix({ id: 51, title: "Netflix", open: [{ dueDay: "2026-11-03", effectiveDay: "2026-11-03", remaining: 120 }] });
    expect(decideMatch(payment({ text: "NETFLIX.COM", amount: 120, day: "2026-11-03" }), [netflix(), basic])).toMatchObject({ status: "linked", cashflowId: 51 });
  });

  it("reads a name fused with و ل ب", () => {
    const allowance: MatchCommitment = {
      id: 80, title: "مصروف ماما", kind: "other", contactId: null, hints: [],
      open: [{ dueDay: "2026-11-01", effectiveDay: "2026-11-01", remaining: 2000 }],
    };
    expect(decideMatch(payment({ text: "حولت لماما 2000", amount: 2000, day: "2026-11-01" }), [allowance]).status).toBe("linked");
  });
});

describe("decideMatch reads a name in any script and spelling (decision 0065)", () => {
  const shahid: MatchCommitment = {
    id: 90, title: "شاهد", kind: "subscription", contactId: null, hints: [],
    open: [{ dueDay: "2026-11-05", effectiveDay: "2026-11-05", remaining: 250 }],
  };
  it.each(["SHAHID.NET", "اشتراك شاااهد اتدفع", "جددت shahed", "دفعت لشاهيد"])("links «%s» to a commitment called «شاهد»", (text) => {
    expect(decideMatch(payment({ text, amount: 250, day: "2026-11-05" }), [shahid]).status).toBe("linked");
  });
  it("does not take «شاهدت فيلم» for it", () => {
    expect(decideMatch(payment({ text: "شاهدت فيلم", amount: 250, day: "2026-11-05" }), [shahid]).status).not.toBe("linked");
  });
});

describe("decideMatch reads a name said in pieces (decision 0074)", () => {
  const chatgpt: MatchCommitment = {
    id: 91, title: "ChatGPT", kind: "subscription", contactId: null, hints: [], aliases: ["ChatGPT", "شات جي بي تي"],
    open: [{ dueDay: "2026-11-05", effectiveDay: "2026-11-05", remaining: 1000 }],
  };
  const claude: MatchCommitment = {
    id: 92, title: "Claude", kind: "subscription", contactId: null, hints: [], aliases: ["Claude", "كلود", "Claude Code", "كلود كود"],
    open: [{ dueDay: "2026-11-05", effectiveDay: "2026-11-05", remaining: 1000 }],
  };
  // Only its two names, as a commitment saved before the catalog had aliases: the name said in pieces still finds it.
  it.each(["دفعت تشات جي بي تي", "اشتراك chat gpt اتدفع", "OPENAI *CHATGPT SUBSCR"])("links «%s» to ChatGPT", (text) => {
    expect(decideMatch(payment({ text, amount: 1000, day: "2026-11-05" }), [chatgpt, claude])).toMatchObject({ status: "linked", cashflowId: 91 });
  });
  it("links «جددت كلود كود» to Claude, not to ChatGPT", () => {
    expect(decideMatch(payment({ text: "جددت كلود كود", amount: 1000, day: "2026-11-05" }), [chatgpt, claude])).toMatchObject({ status: "linked", cashflowId: 92 });
  });
  it("does not link a payment that names neither", () => {
    expect(decideMatch(payment({ text: "دفعت كهربا", amount: 1000, day: "2026-11-05" }), [chatgpt, claude]).status).not.toBe("linked");
  });
});
