/**
 * The views and presses an advertiser is shown, against a migrated MySQL (npm run test:db): only a signed-in person
 * counts, only for a campaign that is running, once an hour, and the app is given only what the card shows.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { adClicks, adImpressions, ads } from "../db/schema";
import { db } from "../api/queries/connection";
import { appRouter } from "../api/router";

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const VIEWER = 97_201;
const RUNNING = 97_211;
const STOPPED = 97_212;
const ENDED = 97_213;
const MISSING = 97_219;
const campaigns = [RUNNING, STOPPED, ENDED, MISSING];
const as = (user: { id: number; type: "local" | "oauth" } | null) =>
  appRouter.createCaller({
    user: user ? { ...user, name: "Viewer", role: "user", plan: "free" } : null,
    req: new Request("http://localhost/api/trpc"),
    ip: "127.0.0.1",
  } as never);
const views = async (adId = RUNNING) => (await db.select().from(adImpressions).where(eq(adImpressions.adId, adId))).length;
const totals = async () => (await db.select({ views: ads.impressions, clicks: ads.clicks }).from(ads).where(eq(ads.id, RUNNING)))[0];

async function clean() {
  await db.delete(adImpressions).where(inArray(adImpressions.adId, campaigns));
  await db.delete(adClicks).where(inArray(adClicks.adId, campaigns));
  await db.delete(ads).where(inArray(ads.id, campaigns));
}

describeWithDatabase("what an ad is counted for", () => {
  beforeAll(clean);
  beforeEach(async () => {
    await clean();
    const card = { title: "Campaign", content: "Words", targetPlan: "all", createdBy: 97_200 };
    await db.insert(ads).values([
      { id: RUNNING, ...card },
      { id: STOPPED, ...card, isActive: false },
      { id: ENDED, ...card, endDate: new Date(Date.now() - 86_400_000) },
    ]);
  });
  afterAll(clean);

  it("counts nobody who is not signed in", async () => {
    await expect(as(null).ads.recordImpression({ adId: RUNNING } as never)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await views()).toBe(0);
  });

  it("counts a person once an hour however often and however fast the app asks, and each identity for itself", async () => {
    await Promise.all(Array.from({ length: 8 }, () => as({ id: VIEWER, type: "local" }).ads.recordImpression({ adId: RUNNING } as never)));
    await as({ id: VIEWER, type: "oauth" }).ads.recordImpression({ adId: RUNNING } as never);
    expect(await views()).toBe(2);
    expect((await totals()).views).toBe(2);
    // An hour later the same person counts again.
    await db.update(adImpressions).set({ impressionToken: "an-earlier-hour" }).where(and(eq(adImpressions.adId, RUNNING), eq(adImpressions.userType, "local")));
    await as({ id: VIEWER, type: "local" }).ads.recordImpression({ adId: RUNNING } as never);
    expect((await totals()).views).toBe(3);
  });

  it("counts nothing for a campaign that is stopped, over or was never there", async () => {
    for (const adId of [STOPPED, ENDED, MISSING]) {
      expect(await as({ id: VIEWER, type: "local" }).ads.recordImpression({ adId } as never)).toEqual({ recorded: false });
      await as({ id: VIEWER, type: "local" }).ads.click({ adId });
      expect(await views(adId)).toBe(0);
      expect(await db.select().from(adClicks).where(eq(adClicks.adId, adId))).toEqual([]);
    }
  });

  it("gives the app the card, without the campaign's numbers or who made it", async () => {
    const card = (await as({ id: VIEWER, type: "local" }).ads.list({ platform: "android" })).find((ad) => ad.id === RUNNING)!;
    expect(Object.keys(card).sort()).toEqual(["content", "id", "imageUrl", "linkUrl", "title"]);
  });
});
