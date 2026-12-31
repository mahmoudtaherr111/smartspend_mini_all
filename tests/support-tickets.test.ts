import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { inAppNotifications, localUsers, supportTickets } from "../db/schema";
import { db } from "../api/queries/connection";
import { appRouter } from "../api/router";
import { readClient } from "../api/lib/client-platform";
import { translateText } from "../api/lib/messages/translate";

describe("client platform user agent with device model", () => {
  it("keeps parsing platform and version when a device model suffix is present", () => {
    expect(readClient("SmartSpend-Mobile (android; production; 1.4.0) Google Pixel 8")).toEqual({
      platform: "android",
      version: "1.4.0",
    });
    expect(readClient("SmartSpend-Mobile (ios; production; 2.1.3) iPhone16,1")).toEqual({
      platform: "ios",
      version: "2.1.3",
    });
  });
});

describe("support validation and error translations", () => {
  it("translates support error messages cleanly into English", () => {
    const messages = [
      "الموضوع قصير أوي. اكتب 3 حروف على الأقل.",
      "التفاصيل قصيرة أوي. اكتب 10 حروف على الأقل.",
      "التذكرة دي اتقفلت. افتح طلب جديد لو لسه محتاج مساعدة.",
      "التذكرة دي وصلت لأقصى طول للردود. افتح طلب جديد عشان نكمل مساعدتك.",
      "ردود التذكرة وصلت لأقصى طول مسموح. اقفل التذكرة أو افتح طلب جديد.",
    ];
    for (const msg of messages) {
      const en = translateText(msg, "en");
      expect(en).not.toBe(msg);
      expect(/[\u0600-\u06FF]/.test(en)).toBe(false);
    }
  });
});

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const OWNER = 94_501;
const OTHER = 94_502;
const ADMIN = 94_503;
const IDS = [OWNER, OTHER, ADMIN];

const asUser = (id: number, role: "user" | "admin" = "user") =>
  appRouter.createCaller({
    user: {
      id,
      name: `User ${id}`,
      type: "local",
      role,
      plan: "free",
      ...(role === "admin" ? { staffUntil: Date.now() + 3_600_000 } : {}),
    },
    req: new Request("http://localhost/api/trpc"),
    ip: "127.0.0.1",
  } as never);

async function clean() {
  await db.delete(inAppNotifications).where(inArray(inAppNotifications.userId, IDS));
  await db.delete(supportTickets).where(inArray(supportTickets.userId, IDS));
  await db.delete(localUsers).where(inArray(localUsers.id, IDS));
}

describeWithDatabase("support tickets validation and follow-ups", () => {
  beforeAll(async () => {
    await clean();
    await db.insert(localUsers).values([
      { id: OWNER, phone: "01000094501", password: "x", name: "Owner", role: "user" },
      { id: OTHER, phone: "01000094502", password: "x", name: "Other", role: "user" },
      { id: ADMIN, phone: "01000094503", password: "x", name: "Admin", role: "admin" },
    ]);
  });

  afterAll(clean);

  it("rejects whitespace-only or short subject/message with Arabic messages", async () => {
    await expect(
      asUser(OWNER).support.create({ subject: "   ", message: "this message is long enough" }),
    ).rejects.toThrow("الموضوع قصير أوي");
    await expect(
      asUser(OWNER).support.create({ subject: "مشكلة", message: "مش شغال" }),
    ).rejects.toThrow("التفاصيل قصيرة أوي");
  });

  it("lets the owner follow up, enforces ownership, and preserves earlier support responses", async () => {
    const created = await asUser(OWNER).support.create({
      subject: "مشكلة في الحساب",
      message: "التطبيق بيقف لما أفتح شاشة التقويم",
    });
    const ticketId = created.ticketId;

    await asUser(ADMIN, "admin").support.respond({
      id: ticketId,
      response: "الرد الأول من الفريق",
      status: "resolved",
    });

    await expect(
      asUser(OTHER).support.followUp({
        id: ticketId,
        message: "محاولة وصول لتذكرة شخص تاني",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    await asUser(OWNER).support.followUp({
      id: ticketId,
      message: "المشكلة لسه موجودة بعد تحديث الصفحة",
    });

    const [afterFollowUp] = await db.select().from(supportTickets).where(eq(supportTickets.id, ticketId));
    expect(afterFollowUp.status).toBe("open");
    expect(afterFollowUp.message).toContain("التطبيق بيقف لما أفتح شاشة التقويم");
    expect(afterFollowUp.message).toContain("المشكلة لسه موجودة بعد تحديث الصفحة");
    expect(afterFollowUp.message).toContain("\n\n---\n");
    expect(afterFollowUp.message).not.toContain("متابعة من المستخدم");
    expect(afterFollowUp.response).toBe("الرد الأول من الفريق");

    await asUser(ADMIN, "admin").support.respond({
      id: ticketId,
      response: "الرد التاني بعد المراجعة",
      status: "resolved",
    });

    const [afterSecondReply] = await db.select().from(supportTickets).where(eq(supportTickets.id, ticketId));
    expect(afterSecondReply.response).toContain("الرد الأول من الفريق");
    expect(afterSecondReply.response).toContain("الرد التاني بعد المراجعة");

    // Closing the ticket blocks further follow-ups.
    await asUser(OWNER).support.close({ id: ticketId });
    await expect(
      asUser(OWNER).support.followUp({
        id: ticketId,
        message: "محاولة متابعة بعد ما التذكرة اتقفلت",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("caps concatenated ticket message and response sizes before TEXT overflow", async () => {
    const created = await asUser(OWNER).support.create({
      subject: "اختبار حجم النص",
      message: "تفاصيل كافية لفتح تذكرة اختبار الحجم",
    });
    const ticketId = created.ticketId;

    // Seed message and response near the 60_000 UTF-8 byte cap.
    const nearLimit = "a".repeat(59_900);
    await db
      .update(supportTickets)
      .set({ message: nearLimit, response: nearLimit, status: "resolved" })
      .where(eq(supportTickets.id, ticketId));

    await expect(
      asUser(OWNER).support.followUp({
        id: ticketId,
        message: "x".repeat(200),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await expect(
      asUser(ADMIN, "admin").support.respond({
        id: ticketId,
        response: "y".repeat(200),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await expect(
      asUser(ADMIN, "admin").support.respond({
        id: ticketId,
        response: "z".repeat(5001),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
