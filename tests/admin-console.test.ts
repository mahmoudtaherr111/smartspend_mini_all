/**
 * The admin console against a migrated MySQL (npm run test:db): the longest-waiting tickets are on the first page, the
 * download has every column, one meaning of "paying now", an audit log that says from what to what without a secret,
 * what the app learned can be seen and removed, a minimum version cannot lock everyone out, and a person is found
 * however their number is typed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, desc, eq, inArray } from "drizzle-orm";
import {
  adminAuditLogs, localUsers, storePurchases, supportAssignments, supportTickets, systemSettings, userAnalytics,
  userCorrectionRules, userDictionaries, users,
} from "../db/schema";
import { db } from "../api/queries/connection";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { recordCorrection } from "../api/lib/correction-rules";
import { appRouter } from "../api/router";

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const ADMIN = 93_501;
const PERSON = 93_502;
const STAFF = 93_503;
const GOOGLE = 93_504;
const ids = [ADMIN, PERSON, STAFF, GOOGLE];
const PHONE = "01000093502";
const admin = () =>
  appRouter.createCaller({
    user: { id: ADMIN, name: "Console admin", type: "local", role: "admin", plan: "free", staffUntil: Date.now() + 3_600_000 },
    req: new Request("http://localhost/api/trpc"),
    ip: "127.0.0.1",
  } as never);
const SETTINGS_TOUCHED = ["usd_to_egp_rate", "groq_api_key", "mobile_min_version_android", "mobile_min_version_ios", "mobile_store_url_android"];

async function clean() {
  await db.delete(supportAssignments).where(inArray(supportAssignments.staffId, ids));
  for (const table of [supportTickets, userAnalytics, userCorrectionRules, userDictionaries, storePurchases]) await db.delete(table).where(inArray(table.userId, ids));
  await db.delete(adminAuditLogs).where(eq(adminAuditLogs.adminId, ADMIN));
  await db.delete(systemSettings).where(inArray(systemSettings.key, SETTINGS_TOUCHED));
  await db.delete(localUsers).where(inArray(localUsers.id, ids));
  await db.delete(users).where(inArray(users.id, ids));
  invalidateSettingsCache();
}

describeWithDatabase("the admin console", () => {
  beforeAll(async () => {
    await clean();
    await db.insert(localUsers).values([
      { id: ADMIN, name: "Console admin", phone: "01000093501", password: "x", role: "admin" },
      { id: PERSON, name: "Console person", phone: PHONE, password: "x", plan: "pro" },
      { id: STAFF, name: "Console support", phone: "01000093503", password: "x", role: "moderator" },
    ] as never);
    await db.insert(users).values({ id: GOOGLE, unionId: `console-${GOOGLE}`, name: "Console google", email: "console_google@example.invalid" } as never);
  });
  afterAll(clean);

  it("shows whoever waited longest first, reaches every waiting ticket, and finds one's own past the first page", async () => {
    await db.insert(supportTickets).values(
      Array.from({ length: 60 }, (_, i) => ({
        userId: PERSON, userType: "local", subject: `ticket ${i + 1}`, message: "waiting for an answer", status: "open",
        createdAt: new Date(Date.UTC(2026, 9, 1) + i * 3_600_000),
      })),
    );
    const first = await admin().support.listAll({ status: "open", limit: 50 });
    expect(first.total).toBeGreaterThanOrEqual(60);
    expect(first.list[0].subject).toBe("ticket 1");
    const second = await admin().support.listAll({ status: "open", limit: 50, cursor: first.nextCursor });
    expect([...first.list, ...second.list].filter((t) => t.userId === PERSON).map((t) => t.subject)).toEqual(
      Array.from({ length: 60 }, (_, i) => `ticket ${i + 1}`),
    );
    expect(second.nextCursor).toBeNull();

    const last = second.list.at(-1)!;
    await db.insert(supportAssignments).values({ ticketId: last.id, staffId: ADMIN, staffType: "local" });
    const mine = await admin().support.listAll({ status: "open", mine: true, limit: 50 });
    expect(mine.list.map((t) => t.subject)).toEqual(["ticket 60"]);

    const all = await admin().support.listAll({ limit: 50 });
    expect(all.list[0].subject).toBe("ticket 60");
  });

  it("downloads everyone with the phone column, whichever kind of account comes first", async () => {
    const file = await admin().export.allUsers({ format: "csv" });
    const [header, ...rows] = String(file.data).split("\r\n");
    expect(header).toContain('"التليفون"');
    expect(rows.find((row) => row.includes("Console person"))).toContain(PHONE);
    expect(rows[0].startsWith('"OAuth"')).toBe(true);
  });

  it("counts the same people as paying on the home page and the money page", async () => {
    const before = { home: (await admin().adminConsole.today()).activeStoreSubs!, money: await admin().adminConsole.money() };
    const hours = (n: number) => new Date(Date.now() + n * 3_600_000);
    await db.insert(storePurchases).values(
      (
        [
          ["active", hours(-72)], // ended, the daily job has not marked it yet
          ["active", hours(-96)],
          ["active", hours(-120)],
          ["cancelled", hours(240)], // cancelled but still paid for
          ["in_grace_period", hours(-1)], // the store is still trying to charge
          ["cancelled", hours(-1)],
        ] as const
      ).map(([status, expiresAt], i) => ({
        userId: PERSON, userType: "local", store: "google_play", storeProductId: "pro_monthly",
        originalTransactionId: `console-${PERSON}-${i}`, purchaseToken: "test", status, expiresAt,
      })),
    );
    const home = (await admin().adminConsole.today()).activeStoreSubs!;
    const money = await admin().adminConsole.money();
    const google = (m: typeof money) => m.activeByStore.find((row) => row.store === "google_play")!.count;
    expect(home - before.home).toBe(2);
    expect(google(money) - google(before.money)).toBe(2);
  });

  it("writes to the audit log from what to what, and only the name of a secret", async () => {
    const entry = async () =>
      (await db.select().from(adminAuditLogs)
        .where(and(eq(adminAuditLogs.adminId, ADMIN), eq(adminAuditLogs.action, "UPDATE_SYSTEM_SETTINGS")))
        .orderBy(desc(adminAuditLogs.id)).limit(1))[0].details;
    await admin().admin.updateSettings({ usd_to_egp_rate: "50", groq_api_key: "secret-old-value-1111" });
    await admin().admin.updateSettings({ usd_to_egp_rate: "5", groq_api_key: "secret-new-value-2222" });
    expect(await entry()).toEqual({ changes: { usd_to_egp_rate: { from: "50", to: "5" } }, secretsChanged: ["groq_api_key"] });
    const logged = JSON.stringify(await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.adminId, ADMIN)));
    expect(logged).not.toMatch(/secret-|1111|2222/);
  });

  it("shows what a correction taught the app, on the person's page and in the list, and removes it", async () => {
    expect(await recordCorrection({
      userId: PERSON, userType: "local", originalText: "قهوة ستاربكس ٩٠", category: "الأكل والشرب",
      subCategory: "قهوة", type: "expense", amount: 90,
    })).toBe(true);
    await db.insert(userDictionaries).values({ userId: PERSON, userType: "local", word: "كشري", category: "الأكل والشرب" });

    const person = { type: "local" as const, id: PERSON };
    const first = await admin().admin.getLearnedRules({ person, limit: 1 });
    const second = await admin().admin.getLearnedRules({ person, limit: 1, cursor: first.nextCursor });
    expect([first.rules[0].kind, second.rules[0].kind]).toEqual(["rule", "word"]);
    expect(first.rules[0].text).toContain("ستاربكس");
    expect(second.nextCursor).toBeNull();
    const everyone = await admin().admin.getLearnedRules({ limit: 100 });
    expect(everyone.rules.some((row) => row.kind === "rule" && row.userId === PERSON)).toBe(true);

    for (const row of [first.rules[0], second.rules[0]]) await admin().admin.deleteLearnedRule({ kind: row.kind, id: row.id });
    expect((await admin().admin.getLearnedRules({ person })).rules).toEqual([]);
  });

  it("refuses a minimum version that is unreadable or newer than any in use, and says how many it stops", async () => {
    const seen = (userId: number, version: string) => ({ userId, userType: "local", event: "app_seen", metadata: { platform: "android", version } });
    await db.insert(userAnalytics).values([seen(PERSON, "1.3.0"), seen(PERSON, "1.4.0"), seen(STAFF, "1.2.0")]);

    await expect(admin().admin.updateSettings({ mobile_min_version_android: "v1.2.0" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(admin().admin.updateSettings({ mobile_min_version_android: "10.0.0", usd_to_egp_rate: "7" })).rejects.toMatchObject({
      code: "BAD_REQUEST", message: expect.stringContaining("1.4.0"),
    });
    const stored = await db.select().from(systemSettings).where(eq(systemSettings.key, "mobile_min_version_android"));
    expect(stored).toEqual([]);

    expect(await admin().adminConsole.minVersionImpact({ platform: "android", version: "1.4.0" })).toEqual({
      platform: "android", newest: "1.4.0", total: 2, stopped: 1,
    });
    await admin().admin.updateSettings({
      mobile_min_version_android: "1.4.0",
      mobile_store_url_android: "https://play.google.com/store/apps/details?id=com.smartspend.app",
    });
    await admin().admin.updateSettings({ mobile_min_version_android: "" });
  });

  it("finds a person however their number is typed, and lists staff and a plan a page at a time", async () => {
    const found = async (query: string) => (await admin().adminConsole.searchPeople({ query })).people.map((p) => p.id);
    for (const query of [PHONE, "٠١٠٠٠٠٩٣٥٠٢", "+201000093502", "0100 009 3502", "00201000093502", "0100-009-3502"]) {
      expect(await found(query), query).toEqual([PERSON]);
    }

    const everyone: number[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await admin().adminConsole.searchPeople({ query: "Console", limit: 1, cursor });
      everyone.push(...page.people.map((p) => p.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(everyone.sort()).toEqual(ids);

    const staff = await admin().adminConsole.searchPeople({ query: "Console", role: "staff" });
    expect(staff.people.map((p) => p.id).sort()).toEqual([ADMIN, STAFF]);
    const pro = await admin().adminConsole.searchPeople({ query: "Console", plan: "pro" });
    expect(pro.people.map((p) => p.id)).toEqual([PERSON]);
  });

  it("finds a number pasted with hidden direction marks or other dashes, and an email with its underscore", async () => {
    const found = async (query: string) => (await admin().adminConsole.searchPeople({ query })).people.map((p) => p.id);
    for (const query of [
      "\u202A+20 100 009 3502\u202C", "\u2066+20 100 009 3502\u2069", "\u200F01000093502",
      "0100\u2011009\u20113502", "0100\u2013009\u20133502", "+20 0100 009 3502",
    ]) {
      expect(await found(query), JSON.stringify(query)).toEqual([PERSON]);
    }
    expect(await found("console_google@example.invalid")).toEqual([GOOGLE]);
    expect(await found("\u200Fconsole_google")).toEqual([GOOGLE]);
    // The underscore and the percent sign are only themselves, not "any character".
    expect(await found("Cons_le")).toEqual([]);
    expect(await found("Cons%google")).toEqual([]);
  });

  it("has no procedure that asks an outside service for a model list on a settings page", () => {
    expect(Object.keys(appRouter._def.procedures)).not.toContain("admin.getAvailableModels");
  });
});
