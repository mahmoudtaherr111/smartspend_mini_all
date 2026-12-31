import { z } from "zod";
import {
  router,
  authedProcedure,
  adminProcedure,
  moderatorProcedure,
  hasOpenStaffSession,
} from "./middleware";
import { env } from "./lib/env";
import { isIpInAllowlist } from "./lib/proxy-list";
import { TRPCError } from "@trpc/server";
import { db } from "./queries/connection";
import { supportAssignments, supportTickets, users, localUsers, inAppNotifications } from "../db/schema";
import { logAdminAction } from "./lib/admin-audit";
import { eq, desc, asc, and, sql, count, inArray, gt, lt } from "drizzle-orm";

const MAX_TICKET_TEXT_BYTES = 60_000;
const SUBJECT_TOO_SHORT = "الموضوع قصير أوي. اكتب 3 حروف على الأقل.";
const MESSAGE_TOO_SHORT = "التفاصيل قصيرة أوي. اكتب 10 حروف على الأقل.";

export const supportRouter = router({
  // ─── Create Ticket ───
  create: authedProcedure
    .input(
      z.object({
        subject: z.string().trim().max(255),
        message: z.string().trim().max(5000),
        priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
        contactPhone: z.string().min(10).max(20).optional(),
        contactEmail: z.union([z.string().email(), z.literal("")]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.subject.length < 3) {
        throw new TRPCError({ code: "BAD_REQUEST", message: SUBJECT_TOO_SHORT });
      }
      if (input.message.length < 10) {
        throw new TRPCError({ code: "BAD_REQUEST", message: MESSAGE_TOO_SHORT });
      }
      const phone = input.contactPhone?.trim();
      const email = input.contactEmail?.trim();
      const messageBody =
        phone || email
          ? [
              "[بيانات التواصل]",
              phone ? `هاتف: ${phone}` : null,
              email ? `إيميل: ${email}` : null,
              "",
              input.message.trim(),
            ]
              .filter(Boolean)
              .join("\n")
          : input.message.trim();

      const result = await db.insert(supportTickets).values({
        userId: ctx.user.id,
        userType: ctx.user.type,
        subject: input.subject,
        message: messageBody,
        priority: input.priority,
        status: "open",
      });
      return { success: true, ticketId: Number(result[0].insertId) };
    }),

  // ─── Follow Up on Ticket ───
  followUp: authedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        message: z.string().trim().max(5000),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.message.length < 10) {
        throw new TRPCError({ code: "BAD_REQUEST", message: MESSAGE_TOO_SHORT });
      }
      const [ticket] = await db
        .select()
        .from(supportTickets)
        .where(
          and(
            eq(supportTickets.id, input.id),
            eq(supportTickets.userId, ctx.user.id),
            eq(supportTickets.userType, ctx.user.type),
          ),
        )
        .limit(1);
      if (!ticket) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "التذكرة غير موجودة",
        });
      }
      if (ticket.status === "closed") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "التذكرة دي اتقفلت. افتح طلب جديد لو لسه محتاج مساعدة.",
        });
      }
      const nextMessage = `${ticket.message.trim()}\n\n---\n${input.message}`;
      if (Buffer.byteLength(nextMessage, "utf8") > MAX_TICKET_TEXT_BYTES) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "التذكرة دي وصلت لأقصى طول للردود. افتح طلب جديد عشان نكمل مساعدتك.",
        });
      }
      await db
        .update(supportTickets)
        .set({
          message: nextMessage,
          status: "open",
        })
        .where(
          and(
            eq(supportTickets.id, input.id),
            eq(supportTickets.userId, ctx.user.id),
            eq(supportTickets.userType, ctx.user.type),
          ),
        );
      return { success: true };
    }),

  // ─── List My Tickets ───
  listMine: authedProcedure.query(async ({ ctx }) => {
    return await db
      .select()
      .from(supportTickets)
      .where(
        and(
          eq(supportTickets.userId, ctx.user.id),
          eq(supportTickets.userType, ctx.user.type),
        ),
      )
      .orderBy(desc(supportTickets.createdAt));
  }),

  // ─── List All Tickets (Admin only) ───
  // Support moderators answer tickets too; everything else in the console stays with admins.
  listAll: moderatorProcedure
    .input(
      z
        .object({
          status: z.string().optional(),
          priority: z.string().optional(),
          /** Only the tickets the caller holds. */
          mine: z.boolean().optional(),
          /** The last ticket of the page before, as `nextCursor` gave it. */
          cursor: z.string().regex(/^\d+$/).nullish(),
          limit: z.number().int().min(1).max(100).default(20),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const { status, priority, mine, cursor, limit = 20 } = input ?? {};

      const filters = [];
      if (status) filters.push(eq(supportTickets.status, status));
      if (priority) filters.push(eq(supportTickets.priority, priority));
      if (mine) {
        filters.push(
          inArray(
            supportTickets.id,
            db
              .select({ id: supportAssignments.ticketId })
              .from(supportAssignments)
              .where(and(eq(supportAssignments.staffId, ctx.user.id), eq(supportAssignments.staffType, ctx.user.type))),
          ),
        );
      }

      // Those still waiting read from the oldest, so whoever waited longest is first; every other view from the newest.
      // Ids are given in the order tickets arrive, and the status index ends in the id.
      const oldestFirst = status === "open";
      const after = cursor ? (oldestFirst ? gt : lt)(supportTickets.id, Number(cursor)) : undefined;
      const rows = await db
        .select()
        .from(supportTickets)
        .where(and(...filters, after))
        .orderBy(oldestFirst ? asc(supportTickets.id) : desc(supportTickets.id))
        .limit(limit + 1);
      const list = rows.slice(0, limit);

      const oauthIds = [...new Set(list.filter((t) => t.userType === "oauth").map((t) => t.userId))];
      const localIds = [...new Set(list.filter((t) => t.userType === "local").map((t) => t.userId))];

      const nameMap = new Map<string, { name: string; avatar: string }>();
      if (oauthIds.length > 0) {
        const oauthRows = await db
          .select({ id: users.id, name: users.name, avatar: users.avatar })
          .from(users)
          .where(inArray(users.id, oauthIds));
        for (const r of oauthRows) nameMap.set(`oauth:${r.id}`, { name: r.name, avatar: r.avatar || "" });
      }
      if (localIds.length > 0) {
        const localRows = await db
          .select({ id: localUsers.id, name: localUsers.name })
          .from(localUsers)
          .where(inArray(localUsers.id, localIds));
        for (const r of localRows) nameMap.set(`local:${r.id}`, { name: r.name, avatar: "" });
      }

      const enrichedList = list.map((t) => {
        const info = nameMap.get(`${t.userType}:${t.userId}`);
        return { ...t, userName: info?.name || "مجهول", userAvatar: info?.avatar || "" };
      });

      const total = await db.select({ count: count() }).from(supportTickets).where(and(...filters));
      return {
        list: enrichedList,
        total: total[0]?.count ?? 0,
        nextCursor: rows.length > limit ? String(list[list.length - 1].id) : null,
      };
    }),

  // ─── Respond to Ticket (GAP-38) ───
  respond: moderatorProcedure
    .input(
      z.object({
        id: z.number(),
        response: z.string().trim().min(1).max(5000),
        status: z
          .enum(["open", "in_progress", "resolved", "closed"])
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const ticket = await db
        .select()
        .from(supportTickets)
        .where(eq(supportTickets.id, input.id))
        .limit(1);
      if (!ticket[0]) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "التذكرة غير موجودة",
        });
      }

      const newStatus = input.status || "resolved";
      const nextResponse = ticket[0].response?.trim()
        ? `${ticket[0].response.trim()}\n\n---\n${input.response}`
        : input.response;
      if (Buffer.byteLength(nextResponse, "utf8") > MAX_TICKET_TEXT_BYTES) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "ردود التذكرة وصلت لأقصى طول مسموح. اقفل التذكرة أو افتح طلب جديد.",
        });
      }
      await db
        .update(supportTickets)
        .set({
          response: nextResponse,
          respondedAt: new Date(),
          status: newStatus,
        })
        .where(eq(supportTickets.id, input.id));

      // In-App Notification (The Bell & Mobile Notification Inbox)
      await db.insert(inAppNotifications).values({
        userId: ticket[0].userId,
        userType: ticket[0].userType,
        title: "رد جديد على تذكرة الدعم الفني 🎫",
        body: `تم الرد على تذكرتك (${ticket[0].subject}): ${input.response.slice(0, 150)}`,
        actionUrl: "/support",
        isRead: false,
      });

      // Mobile Push Notification (GAP-38)
      try {
        const { sendPushToUser } = await import("./notification-engine");
        await sendPushToUser(ticket[0].userId, ticket[0].userType, {
          title: "رد جديد على تذكرة الدعم الفني 🎫",
          body: `تم الرد على تذكرتك (${ticket[0].subject}): ${input.response.slice(0, 150)}`,
          actionUrl: "/support",
          type: "support_reply",
        });
      } catch {
        // non-blocking if push fails
      }

      // Audit Trail
      await logAdminAction(ctx, {
        action: "RESPOND_SUPPORT_TICKET",
        targetType: "support_ticket",
        targetId: String(input.id),
        details: {
          ticketSubject: ticket[0].subject,
          newStatus,
          recipientUserId: ticket[0].userId,
          recipientUserType: ticket[0].userType,
        },
      });

      return { success: true, message: "تم الرد على التذكرة وإشعار المستخدم بنجاح" };
    }),

  // ─── Assign Ticket ───
  /**
   * Gives a ticket to one admin or support moderator, by id and account type (an id alone can name two people), or
   * takes it back with `staffId: null`. The assignee must hold a staff role.
   */
  assign: adminProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        staffId: z.number().int().positive().nullable(),
        staffType: z.enum(["oauth", "local"]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // The ticket keeps its status: one given to someone is still waiting for its reply.
      const [ticket] = await db.select({ id: supportTickets.id }).from(supportTickets).where(eq(supportTickets.id, input.id)).limit(1);
      if (!ticket) throw new TRPCError({ code: "NOT_FOUND", message: "التذكرة غير موجودة" });

      if (input.staffId === null) {
        await db.delete(supportAssignments).where(eq(supportAssignments.ticketId, input.id));
      } else {
        if (!input.staffType) throw new TRPCError({ code: "BAD_REQUEST", message: "نوع حساب الشخص ناقص" });
        const table = input.staffType === "oauth" ? users : localUsers;
        const [staff] = await db.select({ role: table.role }).from(table).where(eq(table.id, input.staffId)).limit(1);
        if (!staff || (staff.role !== "admin" && staff.role !== "moderator")) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "الشخص ده مش من فريق الدعم" });
        }
        await db
          .insert(supportAssignments)
          .values({ ticketId: input.id, staffId: input.staffId, staffType: input.staffType })
          .onDuplicateKeyUpdate({ set: { staffId: input.staffId, staffType: input.staffType, assignedAt: new Date() } });
      }

      await logAdminAction(ctx, {
        action: "ASSIGN_SUPPORT_TICKET",
        targetType: "support_ticket",
        targetId: String(input.id),
        details: input.staffId === null ? { unassigned: true } : { staff: `${input.staffType}:${input.staffId}` },
      });
      return { success: true };
    }),

  // ─── Close Ticket ───
  close: authedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const ticket = await db
        .select()
        .from(supportTickets)
        .where(eq(supportTickets.id, input.id))
        .limit(1);
      if (!ticket[0]) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "التذكرة غير موجودة",
        });
      }
      if (
        ticket[0].userId !== ctx.user.id ||
        ticket[0].userType !== ctx.user.type
      ) {
        if (ctx.user.role !== "admin" || !hasOpenStaffSession(ctx.user) || !isIpInAllowlist(ctx.ip, env.ADMIN_ALLOWED_IPS)) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "غير مصرح لك بالوصول لهذه التذكرة",
          });
        }
      }
      await db
        .update(supportTickets)
        .set({ status: "closed" })
        .where(eq(supportTickets.id, input.id));
      // A ticket closed by staff is a staff change; the owner closing their own is not.
      if (ctx.user.role === "admin") {
        await logAdminAction(ctx, { action: "CLOSE_SUPPORT_TICKET", targetType: "support_ticket", targetId: input.id });
      }
      return { success: true };
    }),
});
