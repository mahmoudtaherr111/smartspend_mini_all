/**
 * The live call's procedures: whether the user can call and how many minutes are left, starting a call
 * (a single-use ticket for the /api/voice/v2 socket), the user's recent calls, and the admin's controls: the calls
 * dashboard, every call with its exact cost, totals, and per-user exceptions to the plan's limits. The call itself
 * runs on the socket; see docs/systems/voice-calls.md.
 */
import { translateText } from "./lib/messages/translate";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, gte, lt } from "drizzle-orm";
import { voiceCalls, voiceProjects, voiceUserOverrides } from "../db/schema";
import { mapModelName } from "./lib/model-mapper";
import { openProviderKey, sealProviderKey } from "./lib/provider-key-crypto";
import { getSystemSettings } from "./lib/settings-cache";
import { clearProjectTrouble, invalidateVoiceProjects, markProjectKey, poolHealth, projectStatuses, testLiveKey } from "./services/voice/gateway/projects";
import { faultsIn, lineStatsSince, suggestedCalls, summarizeLines } from "./services/voice/gateway/line-stats";
import { joinWaitList, leaveWaitList } from "./services/voice/gateway/line-watch";
import { adminProcedure, authedProcedure, router } from "./middleware";
import { db } from "./queries/connection";
import { logAdminAction } from "./lib/admin-audit";
import { getVoiceEntitlements, loadVoiceOverride, totalTokens } from "./services/entitlements/voice";
import { loadVoiceStats } from "./services/voice/admin-stats";
import { EGYPTIAN_VOICES, resolveVoice, voiceGender, voiceLabel } from "./services/voice/brain/voices";
import { assertAiConsent } from "./lib/ai-consent";
import { callEntitlements, startVoiceCall } from "./services/voice/gateway/start-call";
import { PERSONA_IDS, PERSONAS } from "../contracts/personas";
import { usageCostUsd, type UsageTotals } from "./services/voice/gateway/pricing";

const userRef = z.object({ userId: z.number().int().positive(), userType: z.enum(["oauth", "local"]) });

/** What one call cost, split: the live session (from its tokens) and the text models its tools asked (analyst, market). */
function costBreakdown(row: { costUsd: string | null; tokens: unknown; metrics: unknown }) {
  const metrics = (row.metrics ?? {}) as { toolCostUsd?: number; memory?: { costUsd?: number } };
  const live = row.tokens ? usageCostUsd(row.tokens as UsageTotals) : 0;
  const tools = Number(metrics.toolCostUsd ?? 0);
  const memory = Number(metrics.memory?.costUsd ?? 0);
  return {
    totalUsd: Number((Number(row.costUsd ?? 0) + memory).toFixed(6)),
    liveUsd: Number(live.toFixed(6)),
    toolsUsd: Number(tools.toFixed(6)),
    memoryUsd: Number(memory.toFixed(6)),
  };
}

export const voiceRouter = router({
  eligibility: authedProcedure.query(async ({ ctx }) => {
    const { entitlements } = await callEntitlements({ id: ctx.user.id, type: ctx.user.type, plan: ctx.user.plan, role: ctx.user.role });
    return {
      // The ways into the call show unless the plan has no calls or the admin stopped them for everyone.
      available: entitlements.enabled && !entitlements.killSwitch,
      enabled: entitlements.enabled,
      blockedReason: entitlements.blockedReason,
      minutesLeft: Math.floor(entitlements.remainingSecondsThisMonth / 60),
      maxCallSeconds: entitlements.allowedCallSeconds,
      callsLeftToday: entitlements.callsPerDay > 0 ? Math.max(0, entitlements.callsPerDay - entitlements.callsToday) : null,
      // The assistants on (decision 0085); the app starts the call with the user's choice.
      personas: entitlements.personas.enabled.map((id) => PERSONAS[id]),
      // For app builds that still choose a voice: the voices of those assistants.
      voices: entitlements.voices.map((id) => ({ id, label: translateText(voiceLabel(id), ctx.language ?? "ar"), gender: voiceGender(id) })),
      defaultVoice: resolveVoice(undefined, entitlements.voices),
    };
  }),

  startCall: authedProcedure
    .input(z.object({
      persona: z.enum(PERSONA_IDS).optional(),
      voice: z.string().max(40).optional(),
      client: z.enum(["web", "pwa", "android", "ios"]).default("web"),
    }))
    .mutation(async ({ ctx, input }) => {
      await assertAiConsent(ctx.user);
      return startVoiceCall({ id: ctx.user.id, type: ctx.user.type, plan: ctx.user.plan, role: ctx.user.role }, input);
    }),

  /** Every line was busy: tell this user once when one is free, within two hours; `false` takes the wish back. */
  notifyWhenFree: authedProcedure.input(z.object({ wanted: z.boolean().default(true) })).mutation(async ({ ctx, input }) => {
    const user = { id: ctx.user.id, type: ctx.user.type };
    if (input.wanted) await joinWaitList({ ...user, plan: ctx.user.plan });
    else await leaveWaitList(user);
    return { waiting: input.wanted };
  }),

  listCalls: authedProcedure.query(async ({ ctx }) => {
    const rows = await db
      .select({
        id: voiceCalls.id,
        startedAt: voiceCalls.startedAt,
        billedSeconds: voiceCalls.billedSeconds,
        endReason: voiceCalls.endReason,
        memoryStatus: voiceCalls.memoryStatus,
      })
      .from(voiceCalls)
      .where(and(eq(voiceCalls.userId, ctx.user.id), eq(voiceCalls.userType, ctx.user.type)))
      .orderBy(desc(voiceCalls.startedAt))
      .limit(20);
    return { calls: rows };
  }),

  /** The admin console's calls dashboard: counts, minutes, cost and speed over the last days, never content. */
  adminStats: adminProcedure
    .input(z.object({ days: z.union([z.literal(1), z.literal(7), z.literal(30)]).default(7) }))
    .query(({ input }) => loadVoiceStats(input.days)),

  /** Every call with what it cost exactly (USD at Google's published rates), newest first, optionally for one user. */
  adminCalls: adminProcedure
    .input(z.object({
      days: z.number().int().min(1).max(366).default(30),
      user: userRef.optional(),
      before: z.string().datetime().optional(),
      limit: z.number().int().min(1).max(200).default(50),
    }))
    .query(async ({ input }) => {
      const since = new Date(Date.now() - input.days * 86_400_000);
      const rows = await db
        .select({
          id: voiceCalls.id,
          userId: voiceCalls.userId,
          userType: voiceCalls.userType,
          startedAt: voiceCalls.startedAt,
          status: voiceCalls.status,
          endReason: voiceCalls.endReason,
          model: voiceCalls.model,
          client: voiceCalls.client,
          billedSeconds: voiceCalls.billedSeconds,
          turns: voiceCalls.turns,
          toolCalls: voiceCalls.toolCalls,
          costUsd: voiceCalls.costUsd,
          tokens: voiceCalls.tokens,
          metrics: voiceCalls.metrics,
        })
        .from(voiceCalls)
        .where(
          and(
            gte(voiceCalls.startedAt, since),
            input.before ? lt(voiceCalls.startedAt, new Date(input.before)) : undefined,
            input.user ? eq(voiceCalls.userId, input.user.userId) : undefined,
            input.user ? eq(voiceCalls.userType, input.user.userType) : undefined,
          ),
        )
        .orderBy(desc(voiceCalls.startedAt))
        .limit(input.limit);
      return {
        calls: rows.map((row) => {
          const metrics = (row.metrics ?? {}) as { analyses?: number; searches?: number; thinkingLevel?: string };
          return {
            id: row.id,
            user: { userId: row.userId, userType: row.userType },
            startedAt: row.startedAt,
            status: row.status,
            endReason: row.endReason,
            model: row.model,
            client: row.client,
            billedSeconds: row.billedSeconds,
            turns: row.turns,
            toolCalls: row.toolCalls,
            tokens: totalTokens(row.tokens),
            cost: costBreakdown(row),
            analyses: Number(metrics.analyses ?? 0),
            searches: Number(metrics.searches ?? 0),
          };
        }),
        nextBefore: rows.length === input.limit ? rows[rows.length - 1].startedAt.toISOString() : null,
      };
    }),

  /** Totals over a period: calls, minutes, tokens and USD, overall and per day (Cairo days are the dashboard's). */
  adminTotals: adminProcedure
    .input(z.object({ days: z.number().int().min(1).max(366).default(30) }))
    .query(async ({ input }) => {
      const since = new Date(Date.now() - input.days * 86_400_000);
      const rows = await db
        .select({
          startedAt: voiceCalls.startedAt,
          userId: voiceCalls.userId,
          userType: voiceCalls.userType,
          billedSeconds: voiceCalls.billedSeconds,
          costUsd: voiceCalls.costUsd,
          tokens: voiceCalls.tokens,
          metrics: voiceCalls.metrics,
          toolCalls: voiceCalls.toolCalls,
          persona: voiceCalls.persona,
        })
        .from(voiceCalls)
        .where(gte(voiceCalls.startedAt, since))
        .limit(100_000);
      const byDay = new Map<string, { calls: number; seconds: number; usd: number; tokens: number }>();
      const callers = new Set<string>();
      // Each assistant on its own (decision 0085): its cost a minute is held to within 3% of the call before it.
      const byPersona = new Map<string, { calls: number; seconds: number; usd: number }>();
      const total = { calls: 0, seconds: 0, tokens: 0, usd: 0, liveUsd: 0, toolsUsd: 0, memoryUsd: 0, toolCalls: 0 };
      for (const row of rows) {
        const cost = costBreakdown(row);
        const tokens = totalTokens(row.tokens);
        total.calls += 1;
        total.seconds += row.billedSeconds ?? 0;
        total.tokens += tokens;
        total.usd += cost.totalUsd;
        total.liveUsd += cost.liveUsd;
        total.toolsUsd += cost.toolsUsd;
        total.memoryUsd += cost.memoryUsd;
        total.toolCalls += row.toolCalls ?? 0;
        callers.add(`${row.userType}:${row.userId}`);
        const day = row.startedAt.toISOString().slice(0, 10);
        const entry = byDay.get(day) ?? { calls: 0, seconds: 0, usd: 0, tokens: 0 };
        entry.calls += 1;
        entry.seconds += row.billedSeconds ?? 0;
        entry.usd += cost.totalUsd;
        entry.tokens += tokens;
        byDay.set(day, entry);
        const who = row.persona ?? "before";
        const persona = byPersona.get(who) ?? { calls: 0, seconds: 0, usd: 0 };
        persona.calls += 1;
        persona.seconds += row.billedSeconds ?? 0;
        persona.usd += cost.totalUsd;
        byPersona.set(who, persona);
      }
      const round = (n: number) => Number(n.toFixed(6));
      return {
        days: input.days,
        callers: callers.size,
        calls: total.calls,
        minutes: Math.round(total.seconds / 6) / 10,
        tokens: total.tokens,
        toolCalls: total.toolCalls,
        usd: { total: round(total.usd), live: round(total.liveUsd), tools: round(total.toolsUsd), memory: round(total.memoryUsd) },
        usdPerMinute: total.seconds ? round(total.usd / (total.seconds / 60)) : 0,
        perPersona: [...byPersona.entries()].map(([persona, entry]) => ({
          persona,
          calls: entry.calls,
          minutes: Math.round(entry.seconds / 6) / 10,
          usd: round(entry.usd),
          usdPerMinute: entry.seconds ? round(entry.usd / (entry.seconds / 60)) : 0,
        })),
        perDay: [...byDay.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([day, entry]) => ({ day, ...entry, usd: round(entry.usd) })),
      };
    }),

  /** Google's Egyptian Arabic voices an assistant can speak with (`persona_<id>_voice`), with gender, pitch and name. */
  adminVoices: adminProcedure.query(() => ({
    voices: Object.entries(EGYPTIAN_VOICES).map(([id, voice]) => ({ id, gender: voice.gender, pitch: voice.pitch, label: voiceLabel(id) })),
  })),

  /** Exceptions to the plan's limits, one row per user that has one. */
  adminOverrides: adminProcedure.query(async () => {
    const rows = await db.select().from(voiceUserOverrides).orderBy(desc(voiceUserOverrides.updatedAt)).limit(500);
    return { overrides: rows };
  }),

  /** One user's limits as the call sees them now (plan + override + usage), for the admin's user view. */
  adminUserLimits: adminProcedure.input(userRef.extend({ plan: z.string().max(20).optional() })).query(async ({ input }) => {
    const entitlements = await getVoiceEntitlements({ id: input.userId, type: input.userType, plan: input.plan, role: "user" });
    return { entitlements, override: await loadVoiceOverride({ id: input.userId, type: input.userType }) };
  }),

  adminSetOverride: adminProcedure
    .input(userRef.extend({
      enabled: z.boolean().nullable().default(null),
      extraMinutesMonth: z.number().int().min(0).max(100_000).default(0),
      maxCallSeconds: z.number().int().min(0).max(7_200).nullable().default(null),
      callsPerDay: z.number().int().min(0).max(1_000).nullable().default(null),
      dailyCostCapUsd: z.number().min(0).max(1_000).nullable().default(null),
      monthlyCostCapUsd: z.number().min(0).max(10_000).nullable().default(null),
      monthlyTokenCap: z.number().int().min(0).max(2_000_000_000).nullable().default(null),
      note: z.string().max(200).nullable().default(null),
    }))
    .mutation(async ({ ctx, input }) => {
      const values = {
        enabled: input.enabled,
        extraMinutesMonth: input.extraMinutesMonth,
        maxCallSeconds: input.maxCallSeconds,
        callsPerDay: input.callsPerDay,
        dailyCostCapUsd: input.dailyCostCapUsd === null ? null : input.dailyCostCapUsd.toFixed(4),
        monthlyCostCapUsd: input.monthlyCostCapUsd === null ? null : input.monthlyCostCapUsd.toFixed(4),
        monthlyTokenCap: input.monthlyTokenCap,
        note: input.note,
        updatedByAdminId: ctx.user.id,
        updatedAt: new Date(),
      };
      await db
        .insert(voiceUserOverrides)
        .values({ userId: input.userId, userType: input.userType, ...values })
        .onDuplicateKeyUpdate({ set: values });
      await logAdminAction(ctx, {
        action: "SET_VOICE_OVERRIDE",
        targetType: "user",
        targetId: input.userId,
        details: { userType: input.userType, ...values, updatedAt: undefined },
      });
      return { ok: true };
    }),

  /**
   * The Google projects calls run on (decision 0086), without their keys: each with its limits and, for the current
   * model, the calls on it now, its new input tokens this minute and how long it is paused after a quota refusal.
   */
  adminProjects: adminProcedure.query(async () => {
    const settings = await getSystemSettings();
    const model = mapModelName(settings.voice_model || "gemini-4-live");
    const rows = await db.select().from(voiceProjects).orderBy(asc(voiceProjects.priority), asc(voiceProjects.id));
    const statuses = await projectStatuses(model);
    const byId = new Map(statuses.map((s) => [s.id, s]));
    const now = Date.now();
    const week = await lineStatsSince(new Date(now - 7 * 86_400_000));
    const day = week.filter((s) => s.slot.getTime() >= now - 86_400_000);
    return {
      lines: {
        day: summarizeLines(day),
        hour: summarizeLines(week.filter((s) => s.slot.getTime() >= now - 3_600_000)),
      },
      model,
      health: await poolHealth(model),
      // What failed in the last day, by quarter hour, project and kind (contracts/voice-faults.ts), newest first.
      faults: faultsIn(day)
        .slice(0, 60)
        .map((fault) => ({
          ...fault,
          label: fault.project === "default" ? "مفتاح «إعداد الذكاء»" : (rows.find((row) => `p${row.id}` === fault.project)?.label ?? "مشروع اتشال"),
        })),
      projects: rows.map((row) => ({
        id: row.id,
        label: row.label,
        tier: row.tier,
        maxCalls: row.maxCalls,
        inputTpm: row.inputTpm,
        isActive: row.isActive,
        priority: row.priority,
        audience: row.audience,
        note: row.note,
        keyReadable: Boolean(openProviderKey(row.apiKeyEncrypted).key),
        keyRefusedAt: row.keyErrorAt,
        status: byId.get(`p${row.id}`) ?? null,
        day: summarizeLines(day.filter((s) => s.project === `p${row.id}`)),
        suggestion: suggestedCalls(week, `p${row.id}`, row.inputTpm),
      })),
      // With no active project, calls run on the admin's settings keys as one project.
      fallback: rows.some((row) => row.isActive) ? null : (byId.get("default") ?? null),
    };
  }),

  adminSaveProject: adminProcedure
    .input(z.object({
      id: z.number().int().positive().optional(),
      label: z.string().trim().min(1).max(60),
      /** Required for a new project; left out to keep the stored key. */
      apiKey: z.string().trim().min(20).max(300).optional(),
      tier: z.enum(["free", "paid"]).default("free"),
      maxCalls: z.number().int().min(0).max(100).default(5),
      inputTpm: z.number().int().min(0).max(100_000_000).default(65_000),
      isActive: z.boolean().default(true),
      audience: z.enum(["all", "paid_plans", "free_plan"]).default("all"),
      priority: z.number().int().min(0).max(1000).default(10),
      note: z.string().max(200).nullable().default(null),
    }))
    .mutation(async ({ ctx, input }) => {
      if (!input.id && !input.apiKey) throw new TRPCError({ code: "BAD_REQUEST", message: "المفتاح مطلوب للمشروع الجديد." });
      // Google's limits are per project: the same key twice looks like ten calls and carries five. An alert names its
      // project, so two may not share a name either.
      const others = (await db.select().from(voiceProjects)).filter((row) => row.id !== input.id);
      const twin = input.apiKey ? others.find((row) => openProviderKey(row.apiKeyEncrypted).key === input.apiKey) : undefined;
      if (twin) throw new TRPCError({ code: "CONFLICT", message: `المفتاح ده متضاف قبل كده في «${twin.label}». كل مشروع محتاج مفتاح من مشروع جوجل مختلف.` });
      if (others.some((row) => row.label === input.label)) throw new TRPCError({ code: "CONFLICT", message: `فيه مشروع اسمه «${input.label}». اختار اسم تاني علشان التنبيهات تبقى واضحة.` });
      const values = {
        label: input.label,
        tier: input.tier,
        maxCalls: input.maxCalls,
        inputTpm: input.inputTpm,
        isActive: input.isActive,
        audience: input.audience,
        priority: input.priority,
        note: input.note,
        updatedAt: new Date(),
        ...(input.apiKey ? { apiKeyEncrypted: sealProviderKey(input.apiKey), keyError: null, keyErrorAt: null } : {}),
      };
      let id = input.id;
      if (id) await db.update(voiceProjects).set(values).where(eq(voiceProjects.id, id));
      else {
        const [result] = await db.insert(voiceProjects).values({ ...values, apiKeyEncrypted: values.apiKeyEncrypted! });
        id = Number(result.insertId);
      }
      invalidateVoiceProjects();
      if (input.id && input.apiKey) await clearProjectTrouble(input.id, mapModelName((await getSystemSettings()).voice_model || "gemini-4-live"));
      await logAdminAction(ctx, {
        action: "SAVE_VOICE_PROJECT",
        targetType: "voice_project",
        targetId: id,
        details: { ...values, apiKeyEncrypted: undefined, keyChanged: Boolean(input.apiKey), updatedAt: undefined },
      });
      return { ok: true, id };
    }),

  adminDeleteProject: adminProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    // The key goes with the row, and a call on it needs the key to reconnect.
    const settings = await getSystemSettings();
    const status = (await projectStatuses(mapModelName(settings.voice_model || "gemini-4-live"))).find((s) => s.id === `p${input.id}`);
    if (status?.inUse)
      throw new TRPCError({ code: "CONFLICT", message: "عليه مكالمات شغالة. وقّفه الأول، ولما المكالمات تخلص شيله." });
    await db.delete(voiceProjects).where(eq(voiceProjects.id, input.id));
    invalidateVoiceProjects();
    await logAdminAction(ctx, { action: "DELETE_VOICE_PROJECT", targetType: "voice_project", targetId: input.id, details: {} });
    return { ok: true };
  }),

  /** Opens one short Live session with a project's key (stored, or one typed before saving). */
  adminTestProject: adminProcedure
    .input(z.object({ id: z.number().int().positive().optional(), apiKey: z.string().trim().min(20).max(300).optional() }))
    .mutation(async ({ input }) => {
      let key = input.apiKey ?? "";
      if (!key && input.id) {
        const [row] = await db.select({ apiKeyEncrypted: voiceProjects.apiKeyEncrypted }).from(voiceProjects).where(eq(voiceProjects.id, input.id));
        key = row ? openProviderKey(row.apiKeyEncrypted).key : "";
      }
      if (!key) throw new TRPCError({ code: "BAD_REQUEST", message: "مفيش مفتاح نجرّبه." });
      const settings = await getSystemSettings();
      const model = mapModelName(settings.voice_model || "gemini-4-live");
      const result = await testLiveKey(key, model);
      // A stored key that works opens its project again; one Google refuses closes it.
      if (input.id && !input.apiKey && (result.ok || result.reason === "provider_key"))
        await markProjectKey(input.id, result.ok ? null : "refused");
      if (input.id && !input.apiKey && result.ok) await clearProjectTrouble(input.id, model);
      return result;
    }),

  adminDeleteOverride: adminProcedure.input(userRef).mutation(async ({ ctx, input }) => {
    await db
      .delete(voiceUserOverrides)
      .where(and(eq(voiceUserOverrides.userId, input.userId), eq(voiceUserOverrides.userType, input.userType)));
    await logAdminAction(ctx, { action: "DELETE_VOICE_OVERRIDE", targetType: "user", targetId: input.userId, details: { userType: input.userType } });
    return { ok: true };
  }),
});
