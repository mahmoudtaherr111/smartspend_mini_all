import { describe, expect, it } from "vitest";
import {
  buildDefaultSmartProfile,
  cleanNameAndRelationship,
  mergeSmartProfilePatch,
  storedSpendingBehavior,
  summarizeProfileForAI,
} from "./user-profile-service";
import { parseNameAndRelationship } from "../lib/relationship-normalizer";

describe("user profile service helpers", () => {
  it("creates a smart profile from legacy fields", () => {
    const profile = buildDefaultSmartProfile(
      { id: 1, type: "local", name: "Mona", phone: "01000000000" },
      {
        monthlyIncome: "15000.00",
        financialGoal: "budgeting",
        financialPersonality: "balanced",
        profileCompleted: true,
      },
    );

    expect(profile.basicInfo.name).toBe("Mona");
    expect(profile.basicInfo.phone).toBe("01000000000");
    expect(profile.financialInfo.averageMonthlyIncome).toBe(15000);
    expect(profile.financialInfo.primaryGoal).toBe("budgeting");
    expect(profile.aiInferredAttributes.financialPersonality).toBe("balanced");
    expect(profile.profileCompleted).toBe(true);
  });

  it("merges structured patches without deleting existing sections", () => {
    const profile = buildDefaultSmartProfile({
      id: 1,
      type: "oauth",
      name: "Ali",
    });
    const next = mergeSmartProfilePatch(profile, {
      lifestyleInfo: { hasChildren: true, childrenCount: 2 },
      preferences: { detailLevel: "detailed" },
    });

    expect(next.basicInfo.name).toBe("Ali");
    expect(next.lifestyleInfo.hasChildren).toBe(true);
    expect(next.lifestyleInfo.childrenCount).toBe(2);
    expect(next.preferences.alertsEnabled).toBe(true);
    expect(next.preferences.detailLevel).toBe("detailed");
  });
});

describe("the spending behaviour and the learning events", () => {
  // What a few saves left behind while every read appended the events to the stored value.
  const grown =
    "بيصرف أكتر في آخر الشهر\nأحدث أحداث التعلم:\n- onboarding_answer: {}\nأحدث أحداث التعلم:\n- profile_edit: {}";

  it("cuts what reads used to append, and keeps what was inferred", () => {
    expect(storedSpendingBehavior(grown)).toBe("بيصرف أكتر في آخر الشهر");
    expect(storedSpendingBehavior("أحدث أحداث التعلم:\n- x")).toBeNull();
    expect(storedSpendingBehavior("متوازن")).toBe("متوازن");
    expect(storedSpendingBehavior(null)).toBeNull();
  });

  it("gives the prompt the events once, on their own line", () => {
    const profile = buildDefaultSmartProfile({ id: 1, type: "local", name: "Mona" });
    profile.aiInferredAttributes.spendingBehavior = grown;
    profile.aiInferredAttributes.recentLearningEvents = ["onboarding_answer", "profile_edit"];
    const summary = summarizeProfileForAI(profile);
    expect(summary).toContain("Spending behavior: بيصرف أكتر في آخر الشهر\n");
    expect(summary).toContain("Recent learning: onboarding_answer; profile_edit");
    expect(summary).not.toContain("أحدث أحداث التعلم");
  });
});

describe("dynamic contact cleaning", () => {
  it("keeps a name exactly as given, with or without a relationship", () => {
    expect(cleanNameAndRelationship("أحمد")).toEqual({ name: "أحمد", relationship: null });
    expect(cleanNameAndRelationship(" أحمد ", "")).toEqual({ name: "أحمد", relationship: null });
    expect(cleanNameAndRelationship("أحمد", "صاحبي")).toEqual({ name: "أحمد", relationship: "صاحبي" });
  });

  it("never takes one word of a kunya, a title or a full name for the person", () => {
    for (const name of ["أبو علي", "أم محمد", "الحاج علي", "عم سيد", "مس هبة", "دكتور سامي", "مرات أحمد", "أحمد سمير", "محل أبو أحمد", "أحمد السواق"]) {
      expect(cleanNameAndRelationship(name, "شخص معروف"), name).toEqual({ name, relationship: "شخص معروف" });
      expect(parseNameAndRelationship(name, "أصدقاء"), name).toEqual({ name, relationship: "صديق" });
    }
  });

  it("reads a relation said beside the name, and recognizes kinship terms", () => {
    expect(cleanNameAndRelationship("سلمى أختي")).toEqual({ name: "سلمى", relationship: "أختي" });
    expect(cleanNameAndRelationship("أم محمد صاحبتي", "شخص معروف")).toEqual({ name: "أم محمد", relationship: "صاحبتي" });
    expect(cleanNameAndRelationship("التوضيح: علي", "أصدقاء/علي صاحبك")).toEqual({ name: "علي", relationship: "صاحبك" });
    expect(cleanNameAndRelationship("أمي")).toEqual({ name: "أمي", relationship: "أم" });
    expect(parseNameAndRelationship("صاحبي جلال", "أصدقاء")).toEqual({ name: "جلال", relationship: "صاحبي" });
    expect(parseNameAndRelationship("ماما والدتك", "العائلة")).toEqual({ name: "ماما", relationship: "والدتك" });
    expect(parseNameAndRelationship("عمي حسن", "العائلة")).toEqual({ name: "عمي حسن", relationship: "عمي" });
    expect(parseNameAndRelationship("محمود موظف عندي", "موظفين")).toEqual({ name: "محمود", relationship: "موظف عندي" });
    expect(parseNameAndRelationship("أخويا", "العائلة")).toEqual({ name: "شخص", relationship: "أخويا" });
  });

  it("rejects noisy or placeholder names", () => {
    for (const noise of ["شخص", "عام", "حد", "واحد", "الناس", "من غير اسم"]) {
      expect(cleanNameAndRelationship(noise)).toEqual({ name: null, relationship: null });
    }
  });
});
