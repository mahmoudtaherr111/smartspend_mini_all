import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, adminProcedure } from "./middleware";
import { getDb } from "./queries/connection";
import { localUsers, systemSettings, users, whatsappContacts, whatsappMessages } from "../db/schema";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { logAdminAction } from "./lib/admin-audit";
import { createLogger, phoneTail } from "./lib/log";
import {
  businessNumber,
  createTemplate,
  listTemplates,
  sendText,
  toWhatsAppNumber,
  whatsAppConfig,
  type BusinessNumber,
} from "./lib/whatsapp/client";
import { PRODUCT_TEMPLATES } from "./lib/whatsapp/templates";
import { getSystemSettings, invalidateSettingsCache } from "./lib/settings-cache";
import { startOfBusinessDay } from "./lib/app-time";

const log = createLogger("admin-whatsapp");

function localNumber(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("20") && digits.length === 12) return `0${digits.slice(2)}`;
  if (digits.length === 10 && digits.startsWith("1")) return `0${digits}`;
  return digits;
}

export const adminWhatsappRouter = router({
  getStatus: adminProcedure.query(async () => {
    const config = whatsAppConfig();
    let business: BusinessNumber | null = null;

    if (config) {
      try {
        business = await businessNumber(config);
      } catch (err) {
        log.warn({ err }, "Could not fetch business number from Meta Graph API");
      }
    }

    const db = getDb();

    // Audience & Consent metrics
    const [consentRow] = await db
      .select({
        total: sql<number>`count(*)`,
        reports: sql<number>`sum(case when ${whatsappContacts.reportsConsent} = 1 then 1 else 0 end)`,
        reminders: sql<number>`sum(case when ${whatsappContacts.remindersConsent} = 1 then 1 else 0 end)`,
        marketing: sql<number>`sum(case when ${whatsappContacts.marketingConsent} = 1 then 1 else 0 end)`,
        optedOut: sql<number>`sum(case when ${whatsappContacts.optedOutAt} is not null then 1 else 0 end)`,
      })
      .from(whatsappContacts);

    // Cairo business day start for today's outbox counters
    const startOfToday = startOfBusinessDay();
    const [metricsRow] = await db
      .select({
        total: sql<number>`count(*)`,
        queued: sql<number>`sum(case when ${whatsappMessages.status} = 'queued' then 1 else 0 end)`,
        sending: sql<number>`sum(case when ${whatsappMessages.status} = 'sending' then 1 else 0 end)`,
        sent: sql<number>`sum(case when ${whatsappMessages.status} = 'sent' then 1 else 0 end)`,
        delivered: sql<number>`sum(case when ${whatsappMessages.status} = 'delivered' then 1 else 0 end)`,
        read: sql<number>`sum(case when ${whatsappMessages.status} = 'read' then 1 else 0 end)`,
        failed: sql<number>`sum(case when ${whatsappMessages.status} = 'failed' then 1 else 0 end)`,
      })
      .from(whatsappMessages)
      .where(sql`${whatsappMessages.createdAt} >= ${startOfToday}`);

    return {
      configured: config !== null,
      phoneNumberId: config?.phoneNumberId ?? null,
      apiVersion: config?.apiVersion ?? "v21.0",
      business,
      consent: {
        total: Number(consentRow?.total ?? 0),
        reports: Number(consentRow?.reports ?? 0),
        reminders: Number(consentRow?.reminders ?? 0),
        marketing: Number(consentRow?.marketing ?? 0),
        optedOut: Number(consentRow?.optedOut ?? 0),
      },
      todayMetrics: {
        total: Number(metricsRow?.total ?? 0),
        queued: Number(metricsRow?.queued ?? 0),
        sending: Number(metricsRow?.sending ?? 0),
        sent: Number(metricsRow?.sent ?? 0),
        delivered: Number(metricsRow?.delivered ?? 0),
        read: Number(metricsRow?.read ?? 0),
        failed: Number(metricsRow?.failed ?? 0),
      },
    };
  }),

  getTemplates: adminProcedure.query(async () => {
    const config = whatsAppConfig();
    let remoteTemplates: Array<{ name: string; status: string; category: string; language: string }> = [];

    if (config && config.wabaId) {
      try {
        remoteTemplates = await listTemplates(config);
      } catch (err) {
        log.warn({ err }, "Could not fetch remote templates from Meta");
      }
    }

    return PRODUCT_TEMPLATES.map((t) => {
      const remote = remoteTemplates.find((r) => r.name === t.name);
      return {
        name: t.name,
        category: t.category,
        status: remote?.status ?? "LOCAL_ONLY",
        definition: t.definition,
      };
    });
  }),

  syncTemplates: adminProcedure.mutation(async () => {
    const config = whatsAppConfig();
    if (!config) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "WhatsApp Cloud API is not configured",
      });
    }

    const results: Array<{ name: string; status: string; error?: string }> = [];
    for (const template of PRODUCT_TEMPLATES) {
      try {
        await createTemplate(config, template.definition);
        results.push({ name: template.name, status: "SUBMITTED" });
      } catch (err: any) {
        results.push({ name: template.name, status: "ERROR", error: err.message });
      }
    }
    return { success: true, results };
  }),

  getSettings: adminProcedure.query(async () => {
    const settings = await getSystemSettings();
    return {
      otpEnabled: settings["whatsapp_otp_enabled"] === "true",
      reportsEnabled: settings["whatsapp_reports_enabled"] !== "false",
      marketingPaused: settings["whatsapp_marketing_paused"] === "true",
    };
  }),

  updateSettings: adminProcedure
    .input(
      z.object({
        otpEnabled: z.boolean().optional(),
        reportsEnabled: z.boolean().optional(),
        marketingPaused: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const entries: [string, string | undefined][] = [
        ["whatsapp_otp_enabled", input.otpEnabled !== undefined ? String(input.otpEnabled) : undefined],
        ["whatsapp_reports_enabled", input.reportsEnabled !== undefined ? String(input.reportsEnabled) : undefined],
        ["whatsapp_marketing_paused", input.marketingPaused !== undefined ? String(input.marketingPaused) : undefined],
      ];

      for (const [key, value] of entries) {
        if (value === undefined) continue;
        await db
          .insert(systemSettings)
          .values({ key, value })
          .onDuplicateKeyUpdate({ set: { value } });
      }
      invalidateSettingsCache();
      await logAdminAction(ctx, {
        action: "UPDATE_WHATSAPP_SETTINGS",
        targetType: "whatsapp_setting",
        targetId: "settings",
        details: {
          otpEnabled: input.otpEnabled,
          reportsEnabled: input.reportsEnabled,
          marketingPaused: input.marketingPaused,
        },
      });
      return { success: true };
    }),

  /** People who wrote to the service number in the last 24 hours (free-text reply window is open). */
  getOpenConversations: adminProcedure.query(async () => {
    const db = getDb();
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const contacts = await db
      .select({
        userId: whatsappContacts.userId,
        userType: whatsappContacts.userType,
        waNumber: whatsappContacts.waNumber,
        bsuid: whatsappContacts.bsuid,
        lastInboundAt: whatsappContacts.lastInboundAt,
      })
      .from(whatsappContacts)
      .where(gte(whatsappContacts.lastInboundAt, since))
      .orderBy(desc(whatsappContacts.lastInboundAt))
      .limit(50);

    const oauthIds = [...new Set(contacts.filter((c) => c.userType === "oauth").map((c) => c.userId))];
    const localIds = [...new Set(contacts.filter((c) => c.userType === "local").map((c) => c.userId))];
    const [oauthNames, localNames] = await Promise.all([
      oauthIds.length
        ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, oauthIds))
        : Promise.resolve([]),
      localIds.length
        ? db.select({ id: localUsers.id, name: localUsers.name, phone: localUsers.phone }).from(localUsers).where(inArray(localUsers.id, localIds))
        : Promise.resolve([]),
    ]);
    const nameMap = new Map<string, string>();
    const localPhoneMap = new Map<number, string>();
    for (const u of oauthNames) nameMap.set(`oauth:${u.id}`, u.name);
    for (const u of localNames) {
      nameMap.set(`local:${u.id}`, u.name);
      if (u.phone) localPhoneMap.set(u.id, u.phone);
    }

    return contacts
      .filter((c) => c.lastInboundAt !== null)
      .map((c) => {
        const displayNumber = c.waNumber ?? (c.userType === "local" ? localPhoneMap.get(c.userId) ?? null : null);
        return {
          userId: c.userId,
          userType: c.userType as "oauth" | "local",
          name: nameMap.get(`${c.userType}:${c.userId}`) ?? "مستخدم",
          maskedPhone: displayNumber ? phoneTail(displayNumber) : null,
          canSend: Boolean(displayNumber || c.bsuid),
          lastInboundAt: c.lastInboundAt!.toISOString(),
          windowExpiresAt: new Date(c.lastInboundAt!.getTime() + 24 * 60 * 60 * 1000).toISOString(),
        };
      });
  }),

  sendDirectMessage: adminProcedure
    .input(
      z
        .object({
          phone: z.string().min(8).optional(),
          userId: z.number().int().positive().optional(),
          userType: z.enum(["oauth", "local"]).optional(),
          text: z.string().trim().min(1),
        })
        .refine(
          (value) => Boolean(value.phone) || (value.userId !== undefined && value.userType !== undefined),
          { message: "اختار محادثة أو اكتب رقم." },
        ),
    )
    .mutation(async ({ input, ctx }) => {
      const config = whatsAppConfig();
      if (!config) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "WhatsApp Cloud API is not configured",
        });
      }

      const db = getDb();
      let owner: { userId: number; userType: "oauth" | "local" } | null = null;
      let lastInboundAt: Date | null = null;
      let recipient: string | null = input.phone ?? null;
      let auditTail = input.phone ? phoneTail(input.phone) : "account";

      if (input.userId !== undefined && input.userType !== undefined) {
        const [contact] = await db
          .select({
            userId: whatsappContacts.userId,
            userType: whatsappContacts.userType,
            waNumber: whatsappContacts.waNumber,
            bsuid: whatsappContacts.bsuid,
            lastInboundAt: whatsappContacts.lastInboundAt,
          })
          .from(whatsappContacts)
          .where(and(eq(whatsappContacts.userId, input.userId), eq(whatsappContacts.userType, input.userType)))
          .limit(1);
        if (contact) {
          owner = { userId: contact.userId, userType: contact.userType as "oauth" | "local" };
          lastInboundAt = contact.lastInboundAt ?? null;
          recipient = contact.waNumber ?? contact.bsuid ?? recipient;
          if (!recipient && input.userType === "local") {
            const [account] = await db
              .select({ phone: localUsers.phone })
              .from(localUsers)
              .where(eq(localUsers.id, input.userId))
              .limit(1);
            recipient = account?.phone ?? null;
          }
          auditTail = contact.waNumber ? phoneTail(contact.waNumber) : contact.bsuid ? "bsuid" : auditTail;
        }
      } else if (input.phone) {
        const intl = toWhatsAppNumber(input.phone);
        const [linked] = await db
          .select({
            userId: whatsappContacts.userId,
            userType: whatsappContacts.userType,
            waNumber: whatsappContacts.waNumber,
            lastInboundAt: whatsappContacts.lastInboundAt,
          })
          .from(whatsappContacts)
          .where(eq(whatsappContacts.waNumber, intl))
          .orderBy(desc(whatsappContacts.lastInboundAt))
          .limit(1);
        if (linked) {
          owner = { userId: linked.userId, userType: linked.userType as "oauth" | "local" };
          lastInboundAt = linked.lastInboundAt ?? null;
          recipient = linked.waNumber ?? input.phone;
        } else {
          const local = localNumber(input.phone);
          const [account] = await db
            .select({ id: localUsers.id })
            .from(localUsers)
            .where(eq(localUsers.phone, local))
            .limit(1);
          if (account) {
            owner = { userId: account.id, userType: "local" };
            const [contact] = await db
              .select({ lastInboundAt: whatsappContacts.lastInboundAt, waNumber: whatsappContacts.waNumber })
              .from(whatsappContacts)
              .where(and(eq(whatsappContacts.userId, account.id), eq(whatsappContacts.userType, "local")))
              .limit(1);
            lastInboundAt = contact?.lastInboundAt ?? null;
            recipient = contact?.waNumber ?? input.phone;
          }
        }
      }

      const now = Date.now();
      const isWindowOpen = lastInboundAt && now - lastInboundAt.getTime() < 24 * 60 * 60 * 1000;

      if (!isWindowOpen || !recipient) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "نافذة الـ 24 ساعة للرد الحر مغلقة للمستلم. تفرض سياسة Meta استخدام قالب معتمد (Template Message) خارج هذه النافذة.",
        });
      }

      try {
        const { messageId } = await sendText(config, recipient, input.text);
        const storedRecipient = /^[+\d\s()-]{8,20}$/.test(recipient)
          ? toWhatsAppNumber(recipient).slice(0, 20)
          : null;
        await db.insert(whatsappMessages).values({
          userId: owner?.userId ?? null,
          userType: owner?.userType ?? null,
          recipient: storedRecipient,
          purpose: "admin_direct",
          status: "sent",
          attempts: 1,
          metaMessageId: messageId,
          sentAt: new Date(),
        });
        await logAdminAction(ctx, {
          action: "SEND_WHATSAPP_DIRECT",
          targetType: "whatsapp_message",
          targetId: messageId,
          details: { recipient: auditTail, userType: owner?.userType ?? null },
        });
        return { success: true, message: "تم إرسال الرسالة بنجاح", messageId };
      } catch (err: any) {
        log.error({ err, phone: auditTail }, "Direct WhatsApp message failed");
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: err.message || "فشل إرسال الرسالة",
        });
      }
    }),

  getOutboxLog: adminProcedure
    .input(
      z
        .object({
          limit: z.number().min(1).max(100).default(50),
          status: z.enum(["queued", "sending", "sent", "delivered", "read", "failed"]).optional(),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const limit = input?.limit ?? 50;
      const db = getDb();

      const condition = input?.status ? eq(whatsappMessages.status, input.status) : undefined;
      const query = db
        .select({
          id: whatsappMessages.id,
          recipient: whatsappMessages.recipient,
          purpose: whatsappMessages.purpose,
          templateName: whatsappMessages.templateName,
          status: whatsappMessages.status,
          attempts: whatsappMessages.attempts,
          errorCode: whatsappMessages.errorCode,
          metaMessageId: whatsappMessages.metaMessageId,
          sentAt: whatsappMessages.sentAt,
          deliveredAt: whatsappMessages.deliveredAt,
          readAt: whatsappMessages.readAt,
          failedAt: whatsappMessages.failedAt,
          createdAt: whatsappMessages.createdAt,
        })
        .from(whatsappMessages);

      const rows = condition
        ? await query.where(condition).orderBy(desc(whatsappMessages.id)).limit(limit)
        : await query.orderBy(desc(whatsappMessages.id)).limit(limit);

      return rows.map((r) => ({
        ...r,
        recipient: r.recipient ? phoneTail(r.recipient) : null,
      }));
    }),
});
