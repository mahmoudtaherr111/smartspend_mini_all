import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../api/queries/connection";
import {
  aiConsents,
  aiMemoryEmbeddings,
  aiMemoryItems,
  localUsers,
  userProfiles,
  users,
} from "../db/schema";
import { setAiConsent } from "../api/lib/ai-consent";
import { databaseDeps } from "../api/services/voice/post-call";
import { memoryBrief } from "../api/services/voice/brain/snapshot";
import { putMemory, withMemoryOwnerLock } from "../api/services/ai-memory/slot-store";
import { enforceMemoryCaps } from "../api/services/ai-memory/caps";
import {
  consolidateUser,
  purgeInactiveMemories,
  runMemoryConsolidation,
} from "../api/services/ai-memory/consolidation";
import { buildCallMemoryBrief, markMemoryUsed, recallMemory } from "../api/services/ai-memory/call-brief";
import { memoryLimitsFrom, sectionOf } from "../api/services/ai-memory/sections";
import { slotMeta } from "../api/services/ai-memory/slots";
import { contentHash } from "../api/services/ai-memory/text-utils";
import { getSmartProfile } from "../api/services/user-profile-service";

vi.mock("../api/services/ai-memory/embedding-settings", () => ({
  loadEmbeddingConfig: vi.fn(async () => ({ enabled: false })),
}));

// Needs a MySQL database with the current schema: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");

const user = { userId: 88_952, userType: "local" };
/** The same numeric id as a Google account: another person. */
const other = { userId: 88_952, userType: "oauth" };
const limits = memoryLimitsFrom({});

async function clean() {
  for (const who of [user, other]) {
    await db.delete(aiConsents).where(and(eq(aiConsents.userId, who.userId), eq(aiConsents.userType, who.userType)));
    await db.delete(aiMemoryEmbeddings).where(and(eq(aiMemoryEmbeddings.userId, who.userId), eq(aiMemoryEmbeddings.userType, who.userType)));
    await db.delete(aiMemoryItems).where(and(eq(aiMemoryItems.userId, who.userId), eq(aiMemoryItems.userType, who.userType)));
    await db.delete(userProfiles).where(and(eq(userProfiles.userId, who.userId), eq(userProfiles.userType, who.userType)));
  }
}

const scope = (who = user) => and(eq(aiMemoryItems.userId, who.userId), eq(aiMemoryItems.userType, who.userType));

async function rows(status = "active", who = user) {
  return db
    .select()
    .from(aiMemoryItems)
    .where(and(scope(who), eq(aiMemoryItems.status, status)))
    .orderBy(aiMemoryItems.id);
}

interface Put {
  type: string;
  content: string;
  slot?: string;
  importance?: number;
  observedAt?: Date;
  explicit?: boolean;
  validUntil?: Date;
  who?: typeof user;
}

async function put(item: Put) {
  const who = item.who ?? user;
  const observedAt = item.observedAt ?? new Date();
  return withMemoryOwnerLock(who, (tx) =>
    putMemory(
      tx,
      who,
      {
        ...who,
        memoryType: item.type,
        content: item.content,
        contentHash: contentHash(item.content),
        importance: item.importance ?? 60,
        status: "active",
        metadata: {
          source: "test",
          ...(item.slot ? { slot: item.slot } : {}),
          ...(item.explicit ? { explicit: true } : {}),
          ...(item.validUntil ? { validUntil: item.validUntil.toISOString() } : {}),
        },
      },
      observedAt,
    ),
  );
}

/** A row inserted as the code before sections wrote it: no section, no end date column. */
async function legacy(item: { type: string; content: string; metadata?: Record<string, unknown>; importance?: number; status?: string; updatedAt?: Date }) {
  const [result] = await db.insert(aiMemoryItems).values({
    ...user,
    memoryType: item.type,
    content: item.content,
    contentHash: contentHash(item.content),
    importance: item.importance ?? 60,
    status: item.status ?? "active",
    metadata: item.metadata ?? {},
    ...(item.updatedAt ? { updatedAt: item.updatedAt } : {}),
  });
  return Number(result.insertId);
}

let created = false;

describe("memory sections and caps", () => {
  beforeAll(async () => {
    if (process.env.RUN_DB_INTEGRATION !== "1") return;
    const [local] = await db.select({ id: localUsers.id }).from(localUsers).where(eq(localUsers.id, user.userId));
    const [oauth] = await db.select({ id: users.id }).from(users).where(eq(users.id, other.userId));
    if (local || oauth) throw new Error("memory_fixture_exists");
    await db.insert(localUsers).values({ id: user.userId, name: "MEMORY_SECTIONS", phone: "MEMSEC_88952", password: "synthetic" });
    await db.insert(users).values({ id: other.userId, name: "MEMORY_SECTIONS", unionId: "MEMSEC_88952" });
    created = true;
  });
  beforeEach(clean);
  afterAll(async () => {
    if (!created) return;
    await clean();
    await db.delete(localUsers).where(eq(localUsers.id, user.userId));
    await db.delete(users).where(eq(users.id, other.userId));
  });

  itWithDatabase("the backfill of existing rows files each where sectionOf would", async () => {
    const statements = readFileSync("db/backfills/0071-memory-sections.sql", "utf8")
      .split("\n")
      .filter((line) => !line.startsWith("--"))
      .join("\n")
      .split(/;\s*\n/)
      .map((statement) => statement.trim())
      .filter(Boolean);
    expect(statements).toHaveLength(2);
    const until = new Date("2027-01-05T10:00:00.000Z");
    const cases: Array<{ type: string; metadata: Record<string, unknown> }> = [
      { type: "fact", metadata: { slot: "work.type" } },
      { type: "fact", metadata: { slot: "life:moving", validUntil: until.toISOString() } },
      { type: "preference", metadata: { slot: "preference.detail" } },
      { type: "refusal", metadata: { slot: "refusal:food_budget" } },
      { type: "plan", metadata: { slot: "goal:phone" } },
      { type: "fact", metadata: { slot: "goal:phone" } },
      { type: "followup", metadata: { slot: "followup:installment_amount" } },
      { type: "summary", metadata: { source: "voice_call", day: "2026-11-01" } },
      { type: "followup", metadata: {} },
      { type: "refusal", metadata: {} },
      { type: "preference", metadata: { explicit: true } },
      { type: "plan", metadata: { explicit: true } },
      { type: "preference", metadata: {} },
      { type: "plan", metadata: {} },
      { type: "agreement", metadata: {} },
      { type: "fact", metadata: {} },
      { type: "fact", metadata: { explicit: false } },
    ];
    const ids: number[] = [];
    for (const [index, item] of cases.entries()) ids.push(await legacy({ type: item.type, content: `case ${index}`, metadata: item.metadata }));
    for (const statement of statements) await db.execute(sql.raw(statement));
    const stored = await db.select().from(aiMemoryItems).where(scope());
    for (const [index, item] of cases.entries()) {
      const row = stored.find((candidate) => candidate.id === ids[index])!;
      const expected = sectionOf(item.type, slotMeta(item.metadata).slot, item.metadata.explicit === true);
      expect(row.section, JSON.stringify(item)).toBe(expected);
    }
    const dated = stored.find((row) => row.id === ids[1])!;
    expect(dated.validUntil).not.toBeNull();
    // written as UTC, read as the process's time zone: within a day of the instant
    expect(Math.abs(dated.validUntil!.getTime() - until.getTime())).toBeLessThan(86_400_000);
  });

  itWithDatabase("holds a section to its cap and keeps what was just written", async () => {
    for (let i = 0; i < limits.boundary + 3; i += 1) {
      await put({ type: "refusal", slot: `refusal:topic_${i}`, content: `رفض رقم ${i} للعرض`, importance: 50 + i, observedAt: new Date(Date.UTC(2026, 11, 1, 10, i)) });
    }
    const active = await rows();
    expect(active.filter((row) => row.section === "boundary")).toHaveLength(limits.boundary);
    // the lowest importance went first; the last written is there
    expect(active.some((row) => row.content === `رفض رقم ${limits.boundary + 2} للعرض`)).toBe(true);
    expect(active.some((row) => row.content === "رفض رقم 0 للعرض")).toBe(false);
    expect((await rows("expired")).length).toBe(3);
  });

  itWithDatabase("keeps what was just written even when it is the least important", async () => {
    for (let i = 0; i < limits.note; i += 1) {
      await put({ type: "fact", content: `ملاحظة مهمة ${i}`, explicit: true, importance: 90 });
    }
    await put({ type: "fact", content: "ملاحظة جديدة قليلة الأهمية", explicit: true, importance: 5 });
    const notes = (await rows()).filter((row) => row.section === "note");
    expect(notes).toHaveLength(limits.note);
    expect(notes.some((row) => row.content === "ملاحظة جديدة قليلة الأهمية")).toBe(true);
  });

  itWithDatabase("a note nobody used leaves before one a call used", async () => {
    const used: number[] = [];
    for (let i = 0; i < limits.note; i += 1) {
      await put({ type: "fact", content: `ملاحظة ${i}`, explicit: true, importance: 60 });
    }
    const all = await rows();
    // use all but the third
    for (const row of all) if (row.content !== "ملاحظة 3") used.push(row.id);
    await markMemoryUsed(user, used, new Date());
    await put({ type: "fact", content: "ملاحظة تانية جديدة", explicit: true });
    const left = (await rows()).map((row) => row.content);
    expect(left).not.toContain("ملاحظة 3");
    expect(left).toContain("ملاحظة 0");
  });

  itWithDatabase("marking a memory used does not move the day it was said", async () => {
    await put({ type: "fact", slot: "work.type", content: "بيشتغل مهندس" });
    const [before] = await rows();
    await db.update(aiMemoryItems).set({ updatedAt: new Date("2026-06-01T10:00:00Z") }).where(eq(aiMemoryItems.id, before.id));
    await markMemoryUsed(user, [before.id], new Date("2026-12-10T10:00:00Z"));
    const [after] = await rows();
    expect(after.lastUsedAt?.toISOString()).toBe("2026-12-10T10:00:00.000Z");
    expect(after.updatedAt?.toISOString()).toBe("2026-06-01T10:00:00.000Z");
  });

  itWithDatabase("payday goes to the profile and is not kept as a memory", async () => {
    expect(await put({ type: "fact", slot: "income.payday", content: "بيقبض يوم 25" })).toBe(true);
    expect((await getSmartProfile(user.userId, user.userType)).financialInfo.salaryDay).toBe(25);
    expect(await rows()).toHaveLength(0);
    // a newer statement replaces it
    await put({ type: "fact", slot: "income.payday", content: "قبضه بقى يوم 27", observedAt: new Date(Date.now() + 60_000) });
    expect((await getSmartProfile(user.userId, user.userType)).financialInfo.salaryDay).toBe(27);
    // a delayed older one does not
    expect(await put({ type: "fact", slot: "income.payday", content: "بيقبض يوم 1", observedAt: new Date(Date.now() - 86_400_000) })).toBe(false);
    expect((await getSmartProfile(user.userId, user.userType)).financialInfo.salaryDay).toBe(27);
    expect(await rows()).toHaveLength(0);
  });

  itWithDatabase("income goes to the profile; a sentence with no clear number is kept as it was said; rent stays a memory", async () => {
    await put({ type: "fact", slot: "income.monthly", content: "مرتبه 15000 جنيه" });
    expect((await getSmartProfile(user.userId, user.userType)).financialInfo.averageMonthlyIncome).toBe(15000);
    await put({ type: "fact", slot: "income.payday", content: "بيقبض آخر الشهر" });
    await put({ type: "fact", slot: "housing.rent", content: "بيدفع إيجار 4000" });
    const kept = await rows();
    expect(kept.map((row) => slotMeta(row.metadata).slot).sort()).toEqual(["housing.rent", "income.payday"]);
    expect(kept.every((row) => row.section === "profile")).toBe(true);
  });

  itWithDatabase("folds old calls into monthly digests, keeping the newest whole, and a model rewrites a digest", async () => {
    const days = ["2026-09-03", "2026-09-17", "2026-10-02", "2026-10-21", "2026-11-04", "2026-11-18", "2026-12-01", "2026-12-05", "2026-12-08"];
    for (const [index, day] of days.entries()) {
      await databaseDeps.write(
        { ...user, endedAt: new Date(`${day}T12:00:00Z`) },
        `vc_fold_${index}`,
        { summary: `اتكلموا عن موضوع رقم ${index} بالتفصيل وقرر يراجع مصاريف الشهر ويقلل الأكل برّه ويشوف القسط`, facts: [], closes: [] },
      );
    }
    const episodes = (await rows()).filter((row) => row.section === "episode");
    const digests = episodes.filter((row) => (row.metadata as { kind?: string }).kind === "digest");
    const whole = episodes.filter((row) => (row.metadata as { kind?: string }).kind !== "digest");
    expect(whole).toHaveLength(limits.episodesDetailed);
    expect(digests.map((row) => (row.metadata as { month: string }).month).sort()).toEqual(["2026-09", "2026-10"]);
    expect(whole.map((row) => slotMeta(row.metadata).day).sort()[0]).toBe("2026-11-04");
    // the folded calls are gone, not parked
    expect((await rows("merged")).length).toBe(0);
    expect(await db.select().from(aiMemoryItems).where(and(scope(), eq(aiMemoryItems.memoryType, "summary")))).toHaveLength(7);

    const asked: string[] = [];
    // Without a yes to AI reading the joined text stays, and no model is asked.
    const unasked = await runMemoryConsolidation({ force: true, ask: async (_o, month) => { asked.push(month); return null; } });
    expect(asked).toEqual([]);
    expect(unasked?.modelCalls).toBe(0);
    await setAiConsent({ id: user.userId, type: user.userType }, true);
    const totals = await runMemoryConsolidation({
      force: true,
      ask: async (_owner, month, source) => {
        asked.push(month);
        return `ملخص ${source.slice(0, 60)}`.slice(0, 100);
      },
    });
    expect(totals?.refined).toBe(2);
    expect(asked.sort()).toEqual(["2026-09", "2026-10"]);
    const refined = (await rows()).filter((row) => (row.metadata as { kind?: string }).kind === "digest");
    expect(refined.every((row) => (row.metadata as { refine?: boolean }).refine === false)).toBe(true);
    expect(refined.every((row) => (row.metadata as { method?: string }).method === "model")).toBe(true);
    // idempotent: a second run asks nothing and changes nothing
    asked.length = 0;
    const again = await runMemoryConsolidation({ force: true, ask: async (_o, month) => { asked.push(month); return null; } });
    expect(asked).toEqual([]);
    expect(again?.refined).toBe(0);
    expect((await rows()).length).toBe(7);
  });

  itWithDatabase("keeps twelve digests at most", async () => {
    await withMemoryOwnerLock(user, async (tx) => {
      for (let m = 0; m < 15; m += 1) {
        const month = new Date(Date.UTC(2025, 8 + m, 1)).toISOString().slice(0, 7);
        await tx.insert(aiMemoryItems).values({
          ...user,
          memoryType: "summary",
          section: "episode",
          content: `خلاصة مكالمات ${month}: كلام`,
          contentHash: contentHash(`digest ${month}`),
          importance: 35,
          status: "active",
          metadata: { kind: "digest", month, count: 2, refine: false, method: "model" },
        });
      }
      await enforceMemoryCaps(tx, user, { limits });
    });
    const digests = (await rows()).filter((row) => row.section === "episode");
    expect(digests).toHaveLength(limits.digestsMax);
    const months = digests.map((row) => (row.metadata as { month: string }).month).sort();
    expect(months.at(-1)).toBe("2026-11");
  });

  itWithDatabase("the nightly pass expires, closes, merges, resolves and moves payday to the profile", async () => {
    const now = new Date("2026-12-10T10:00:00Z");
    // an expired follow-up and an offer past its thirty days
    await legacy({ type: "followup", content: "هيشوف قيمة القسط", metadata: { slot: "followup:installment_amount", validUntil: "2026-11-30T10:00:00.000Z", observedAt: "2026-11-09T10:00:00.000Z" } });
    await legacy({ type: "refusal", content: "مش عايز ميزانية للأكل", metadata: { slot: "refusal:food_budget", validUntil: "2026-11-01T10:00:00.000Z", observedAt: "2026-10-02T10:00:00.000Z" } });
    // two statements of one goal slot
    await legacy({ type: "plan", content: "بيحوش لموبايل", metadata: { slot: "goal:phone", observedAt: "2026-10-01T10:00:00.000Z" } });
    await legacy({ type: "plan", content: "غير رأيه وعايز لابتوب", metadata: { slot: "goal:phone", observedAt: "2026-12-01T10:00:00.000Z" } });
    // the same preference twice
    await legacy({ type: "preference", content: "عنده قطة اسمها ميمي في البيت", metadata: {}, importance: 50 });
    await legacy({ type: "preference", content: "عنده قطة اسمها ميمي في البيت دلوقتي", metadata: {}, importance: 70 });
    // old payday and income memories
    await legacy({ type: "fact", content: "بيقبض يوم 27", metadata: { slot: "income.payday", observedAt: "2026-12-02T10:00:00.000Z" } });
    await legacy({ type: "fact", content: "مرتبه 20000 جنيه", metadata: { slot: "income.monthly", observedAt: "2026-12-02T10:00:00.000Z" } });
    for (const row of await db.select().from(aiMemoryItems).where(scope())) {
      await db.update(aiMemoryItems).set({ section: sectionOf(row.memoryType, slotMeta(row.metadata).slot, (row.metadata as { explicit?: boolean }).explicit === true), validUntil: slotMeta(row.metadata).validUntil }).where(eq(aiMemoryItems.id, row.id));
    }
    const counts = await consolidateUser(user, limits, now);
    expect(counts.expired).toBe(2);
    expect(counts.closedFollowups).toBe(1);
    expect(counts.contradicted).toBe(1);
    expect(counts.duplicated).toBe(1);
    expect(counts.routed).toBe(2);
    const active = (await rows()).map((row) => row.content).sort();
    expect(active).toEqual(["عنده قطة اسمها ميمي في البيت دلوقتي", "غير رأيه وعايز لابتوب"].sort());
    const profile = await getSmartProfile(user.userId, user.userType);
    expect(profile.financialInfo.salaryDay).toBe(27);
    expect(profile.financialInfo.averageMonthlyIncome).toBe(20000);
    // a second pass finds nothing to do
    const again = await consolidateUser(user, limits, now);
    expect(again).toMatchObject({ expired: 0, contradicted: 0, duplicated: 0, routed: 0, retired: 0, conflicts: 0 });
    expect(again.caps).toEqual({ evicted: 0, folded: 0, digestsWritten: 0, digestsDropped: 0 });
  });

  itWithDatabase("a payday memory that the profile disagrees with, and cannot date, is flagged and left", async () => {
    await db.insert(userProfiles).values({ ...user, financialInfo: { hasFixedSalary: true, salaryDay: 1 }, onboardingAnswers: {} });
    await legacy({ type: "fact", content: "بيقبض يوم 27", metadata: { slot: "income.payday", observedAt: "2026-12-02T10:00:00.000Z" } });
    const [row] = await rows();
    await db.update(aiMemoryItems).set({ section: "profile" }).where(eq(aiMemoryItems.id, row.id));
    const counts = await consolidateUser(user, limits, new Date("2026-12-10T10:00:00Z"));
    expect(counts.conflicts).toBe(1);
    expect((await getSmartProfile(user.userId, user.userType)).financialInfo.salaryDay).toBe(1);
    const [flagged] = await rows();
    expect((flagged.metadata as { profileConflict?: boolean }).profileConflict).toBe(true);
    // the brief does not say it
    const brief = await buildCallMemoryBrief(user, { touch: false });
    expect(brief.text).not.toContain("27");
    // and a second pass does not count it again
    expect((await consolidateUser(user, limits, new Date("2026-12-10T10:00:00Z"))).conflicts).toBe(0);
  });

  itWithDatabase("deletes what was replaced, closed or expired once the retention days are over, with its vectors", async () => {
    const old = new Date("2026-10-01T10:00:00Z");
    const recent = new Date("2026-12-08T10:00:00Z");
    const ids = [
      await legacy({ type: "fact", content: "قديم مستبدل", status: "replaced", updatedAt: old }),
      await legacy({ type: "followup", content: "قديم مقفول", status: "done", updatedAt: old }),
      await legacy({ type: "fact", content: "قديم منتهي", status: "expired", updatedAt: old }),
      await legacy({ type: "fact", content: "مستبدل حديثا", status: "replaced", updatedAt: recent }),
      await legacy({ type: "fact", content: "نشط قديم", status: "active", updatedAt: old }),
    ];
    await db.insert(aiMemoryEmbeddings).values({ memoryItemId: ids[0], ...user, provider: "test", model: "m", dimensions: 3, vectorHash: "x", vector: [1, 2, 3] });
    const purged = await purgeInactiveMemories(new Date("2026-12-10T10:00:00Z"), 30);
    expect(purged).toBeGreaterThanOrEqual(3);
    const left = (await db.select({ content: aiMemoryItems.content }).from(aiMemoryItems).where(scope())).map((row) => row.content).sort();
    expect(left).toEqual(["مستبدل حديثا", "نشط قديم"].sort());
    expect(await db.select().from(aiMemoryEmbeddings).where(eq(aiMemoryEmbeddings.memoryItemId, ids[0]))).toHaveLength(0);
  });

  itWithDatabase("opens a call with a brief inside its budget, and recalls by question", async () => {
    await put({ type: "fact", slot: "work.type", content: "بيشتغل مهندس برمجيات" });
    await put({ type: "plan", slot: "goal:phone", content: "بيحوش لموبايل جديد", validUntil: new Date(Date.now() + 3 * 86_400_000) });
    await put({ type: "refusal", slot: "refusal:food_budget", content: "مش عايز ميزانية للأكل", validUntil: new Date(Date.now() + 20 * 86_400_000) });
    await put({ type: "fact", content: "عنده قطة اسمها ميمي", explicit: true });
    const brief = await buildCallMemoryBrief(user, { budgetChars: 1600 });
    expect(brief.text).toContain("مهندس برمجيات");
    expect(brief.text).toContain("بيحوش لموبايل");
    expect(brief.text).toContain("ميزانية للأكل");
    // notes are for recall, not for the opening
    expect(brief.text).not.toContain("ميمي");
    expect(brief.chars).toBeLessThanOrEqual(1600);
    const small = await buildCallMemoryBrief(user, { budgetChars: 120, touch: false });
    expect(small.chars).toBeLessThanOrEqual(120);
    // the snapshot's own reader is the brief
    expect((await memoryBrief({ callId: "vc_x", userId: user.userId, userType: "local", plan: "pro", role: "user" })).join("\n")).toBe(brief.text);
    const recalled = await recallMemory(user, "قطة ميمي", 3);
    expect(recalled[0]?.text).toContain("ميمي");
    expect(recalled[0]?.section).toBe("note");
    // what was used is marked
    await vi.waitFor(async () => {
      const used = (await rows()).filter((row) => row.lastUsedAt !== null);
      expect(used.length).toBeGreaterThanOrEqual(3);
    });
  });

  itWithDatabase("never reaches another user's memory", async () => {
    await put({ type: "fact", slot: "work.type", content: "حساب تاني بيشتغل طبيب أسنان", who: other });
    await put({ type: "fact", slot: "work.type", content: "بيشتغل مهندس" });
    expect((await buildCallMemoryBrief(user, { touch: false })).text).not.toContain("طبيب");
    expect((await rows("active", other)).map((row) => row.content)).toEqual(["حساب تاني بيشتغل طبيب أسنان"]);
  });
});
