import { and, eq } from "drizzle-orm";
import {
  localUsers,
  profileLearningEvents,
  userProfiles,
  users,
  userContacts,
} from "../../db/schema";
import { PROFILE_FIELD_KEYS } from "../../contracts/profile-fields";
import { normalizeRelationship, parseNameAndRelationship, isRelationshipTerm } from "../lib/relationship-normalizer";
import { extractExplicitPeopleContext, cleanPersonName } from "../lib/person-resolver";
import { foldName } from "../lib/names/name-key";
import { createLogger } from "../lib/log";

// A profile holds income, goals and the names of the people in someone's life: log counts and ids only
// (golden rule 10).
const log = createLogger("user-profile");

/** Where the learning events used to be appended to the stored spending behaviour. */
const LEARNING_EVENTS_MARKER = "أحدث أحداث التعلم:";

/**
 * The spending behaviour as inferred, without the learning events a read used to append to it: every save wrote the
 * appended text back, so it grew with each onboarding answer or profile edit and went to classification prompts.
 */
export function storedSpendingBehavior(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const at = value.indexOf(LEARNING_EVENTS_MARKER);
  // The old text joined its lines with a literal backslash-n.
  const kept = (at === -1 ? value : value.slice(0, at)).replace(/(\\n|\s)+$/u, "");
  return kept || null;
}

/** Fields of aiInferredAttributes a read fills in and a save must not keep. */
const READ_ONLY_INFERRED_KEYS = ["recentLearningEvents"] as const;

export const SMART_PROFILE_VERSION = 2;

export type UserType = "local" | "oauth" | string;

export interface UserIdentity {
  id: number;
  type: UserType;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  avatar?: string | null;
}

export interface SmartUserProfile {
  basicInfo: Record<string, unknown>;
  financialInfo: Record<string, unknown>;
  lifestyleInfo: Record<string, unknown>;
  onboardingAnswers: Record<string, OnboardingAnswer>;
  aiInferredAttributes: Record<string, unknown>;
  preferences: Record<string, unknown>;
  avatarId: string | null;
  profileVersion: number;
  profileCompleted: boolean;
  lastAiRefreshAt: Date | null;
  legacy: {
    monthlyIncome: number | null;
    financialGoal: string | null;
    financialPersonality: string | null;
  };
  gamification: {
    currentStreak: number;
    highestStreak: number;
  };
}

export interface OnboardingAnswer {
  value?: unknown;
  skipped?: boolean;
  answeredAt?: string;
  updatedAt?: string;
}

export interface SmartProfilePatch {
  basicInfo?: Record<string, unknown>;
  financialInfo?: Record<string, unknown>;
  lifestyleInfo?: Record<string, unknown>;
  onboardingAnswers?: Record<string, OnboardingAnswer>;
  aiInferredAttributes?: Record<string, unknown>;
  preferences?: Record<string, unknown>;
  avatarId?: string | null;
  profileCompleted?: boolean;
}

function asObject(value: unknown): Record<string, unknown> {
  // Handle string JSON (columns are longtext, MySQL2 returns raw strings)
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function deepMerge(
  base: Record<string, unknown>,
  patch?: Record<string, unknown>,
): Record<string, unknown> {
  if (!patch) return base;
  const next = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const current = next[key];
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      current &&
      typeof current === "object" &&
      !Array.isArray(current)
    ) {
      next[key] = deepMerge(
        current as Record<string, unknown>,
        value as Record<string, unknown>,
      );
    } else {
      next[key] = value;
    }
  }
  return next;
}

function isSmartProfileSchemaError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  return (
    message.includes("user_profiles") &&
    [
      "basic_info",
      "financial_info",
      "lifestyle_info",
      "onboarding_answers",
      "ai_inferred_attributes",
      "preferences",
      "avatar_id",
      "profile_version",
      "last_ai_refresh_at",
    ].some((column) => message.includes(column))
  );
}

export function buildDefaultSmartProfile(
  identity: UserIdentity,
  legacy?: {
    monthlyIncome?: unknown;
    financialGoal?: string | null;
    financialPersonality?: string | null;
    profileCompleted?: boolean | null;
    basicInfo?: unknown;
    financialInfo?: unknown;
    lifestyleInfo?: unknown;
    onboardingAnswers?: unknown;
    aiInferredAttributes?: unknown;
    preferences?: unknown;
    avatarId?: string | null;
    profileVersion?: number | null;
    lastAiRefreshAt?: Date | null;
    currentStreak?: number | null;
    highestStreak?: number | null;
  } | null,
): SmartUserProfile {
  const monthlyIncome = toNumber(legacy?.monthlyIncome);
  const financialGoal = legacy?.financialGoal ?? null;
  const financialPersonality = legacy?.financialPersonality ?? null;

  const basicInfo = deepMerge(
    {
      name: identity.name ?? null,
      phone: identity.phone ?? null,
      email: identity.email ?? null,
      profession: null,
    },
    asObject(legacy?.basicInfo),
  );

  const financialInfo = deepMerge(
    {
      averageMonthlyIncome: monthlyIncome,
      incomeSources: [],
      spendingPattern: null,
    },
    asObject(legacy?.financialInfo),
  );

  if (financialGoal && !financialInfo.primaryGoal) {
    financialInfo.primaryGoal = financialGoal;
  }

  return {
    basicInfo,
    financialInfo,
    lifestyleInfo: deepMerge(
      {
        hasChildren: null,
        childrenCount: null,
        childrenNames: [],
        childrenAges: [],
        responsibleForFamily: null,
        livesAlone: null,
        supportsOthers: [],
        fixedMonthlyCommitments: null,
        partnerName: null,
        carOwnership: null,
        carType: null,
        monthlyCarCost: null,
        hasPets: null,
        petNames: [],
        smoking: null,
        subscriptions: [],
        regularContacts: [],
        favoriteSpendingPlaces: [],
        dynamicContacts: [],
      },
      asObject(legacy?.lifestyleInfo),
    ),
    onboardingAnswers: asObject(legacy?.onboardingAnswers) as Record<
      string,
      OnboardingAnswer
    >,
    aiInferredAttributes: deepMerge(
      {
        financialStability: null,
        topSpendingCategories: [],
        topSpendingDays: [],
        weeklySpendingPattern: null,
        spendingBehavior: null,
        hasSpikeSpending: false,
        financialPersonality,
      },
      asObject(legacy?.aiInferredAttributes),
    ),
    preferences: deepMerge(
      {
        reportStyle: "balanced",
        detailLevel: "summary",
        alertsEnabled: true,
        questionFriction: "medium",
      },
      asObject(legacy?.preferences),
    ),
    avatarId: legacy?.avatarId ?? null,
    profileVersion: legacy?.profileVersion ?? SMART_PROFILE_VERSION,
    profileCompleted: Boolean(legacy?.profileCompleted),
    lastAiRefreshAt: legacy?.lastAiRefreshAt ?? null,
    legacy: {
      monthlyIncome,
      financialGoal,
      financialPersonality,
    },
    gamification: {
      currentStreak: legacy?.currentStreak ?? 0,
      highestStreak: legacy?.highestStreak ?? 0,
    },
  };
}

export function mergeSmartProfilePatch(
  current: SmartUserProfile,
  patch: SmartProfilePatch,
): SmartUserProfile {
  return {
    ...current,
    basicInfo: deepMerge(current.basicInfo, patch.basicInfo),
    financialInfo: deepMerge(current.financialInfo, patch.financialInfo),
    lifestyleInfo: deepMerge(current.lifestyleInfo, patch.lifestyleInfo),
    onboardingAnswers: {
      ...current.onboardingAnswers,
      ...(patch.onboardingAnswers || {}),
    },
    aiInferredAttributes: deepMerge(
      current.aiInferredAttributes,
      patch.aiInferredAttributes,
    ),
    preferences: deepMerge(current.preferences, patch.preferences),
    avatarId: patch.avatarId === undefined ? current.avatarId : patch.avatarId,
    profileCompleted:
      patch.profileCompleted === undefined
        ? current.profileCompleted
        : patch.profileCompleted,
    profileVersion: SMART_PROFILE_VERSION,
  };
}

async function getIdentity(
  userId: number,
  userType: string,
): Promise<UserIdentity> {
  const { db } = await import("../queries/connection");
  if (userType === "oauth") {
    const row = await db.query.users.findFirst({ where: eq(users.id, userId) });
    return {
      id: userId,
      type: userType,
      name: row?.name,
      email: row?.email,
      avatar: row?.avatar,
    };
  }
  const row = await db.query.localUsers.findFirst({
    where: eq(localUsers.id, userId),
  });
  return {
    id: userId,
    type: userType,
    name: row?.name,
    phone: row?.phone,
    email: row?.email,
  };
}

export async function getSmartProfile(
  userId: number,
  userType: string,
): Promise<SmartUserProfile> {
  const { db } = await import("../queries/connection");
  const identity = await getIdentity(userId, userType);

  let row: any | undefined;
  try {
    const rows = await db
      .select()
      .from(userProfiles)
      .where(
        and(
          eq(userProfiles.userId, userId),
          eq(userProfiles.userType, userType),
        ),
      )
      .limit(1);
    row = rows[0];
  } catch (err) {
    if (!isSmartProfileSchemaError(err)) throw err;

    log.warn({ err, event: "profile.read.legacy", userId }, "Profile schema mismatch; reading legacy columns");
    const legacyRows = await db
      .select({
        monthlyIncome: userProfiles.monthlyIncome,
        financialGoal: userProfiles.financialGoal,
        financialPersonality: userProfiles.financialPersonality,
        profileCompleted: userProfiles.profileCompleted,
      })
      .from(userProfiles)
      .where(
        and(
          eq(userProfiles.userId, userId),
          eq(userProfiles.userType, userType),
        ),
      )
      .limit(1);
    row = legacyRows[0];
  }

  // Fetch streak from the user identity table (users or localUsers)
  let currentStreak = 0;
  let highestStreak = 0;
  if (userType === "oauth") {
    const u = await db.query.users.findFirst({ where: eq(users.id, userId) });
    if (u) {
      currentStreak = u.currentStreak || 0;
      highestStreak = u.highestStreak || 0;
    }
  } else {
    const u = await db.query.localUsers.findFirst({
      where: eq(localUsers.id, userId),
    });
    if (u) {
      currentStreak = u.currentStreak || 0;
      highestStreak = u.highestStreak || 0;
    }
  }

  if (row) {
    row.currentStreak = currentStreak;
    row.highestStreak = highestStreak;
  } else {
    row = { currentStreak, highestStreak };
  }

  const result = buildDefaultSmartProfile(identity, row);
  
  // Phase 3: Smart Data Stitching
  try {
    const { userContacts, profileLearningEvents } = await import("../../db/schema");
    const { desc } = await import("drizzle-orm");
    
    // Auto-migration: ensure all legacy onboarding and JSON people are in user_contacts table
    if (!result.aiInferredAttributes?.contactsMigratedAll) {
      const allLegacyToMigrate: Array<{ name: string; rel: string }> = [];
      
      if (Array.isArray(result.lifestyleInfo.dynamicContacts)) {
        for (const lc of result.lifestyleInfo.dynamicContacts as any[]) {
          if (lc?.name && typeof lc.name === "string" && lc.name.length >= 2) {
            allLegacyToMigrate.push({ name: lc.name.trim(), rel: lc.relationship || lc.rawRelationship || "شخص معروف" });
          }
        }
      }
      if (Array.isArray(result.lifestyleInfo.regularContacts)) {
        for (const name of result.lifestyleInfo.regularContacts as string[]) {
          if (name && typeof name === "string" && name.trim().length >= 2) {
            allLegacyToMigrate.push({ name: name.trim(), rel: "شخص معروف" });
          }
        }
      }
      if (Array.isArray(result.lifestyleInfo.childrenNames)) {
        for (const name of result.lifestyleInfo.childrenNames as string[]) {
          if (name && typeof name === "string" && name.trim().length >= 2) {
            allLegacyToMigrate.push({ name: name.trim(), rel: "ابن/ابنة" });
          }
        }
      }
      if (Array.isArray(result.lifestyleInfo.siblingsNames)) {
        for (const name of result.lifestyleInfo.siblingsNames as string[]) {
          if (name && typeof name === "string" && name.trim().length >= 2) {
            allLegacyToMigrate.push({ name: name.trim(), rel: "أخ/أخت" });
          }
        }
      }
      if (Array.isArray(result.lifestyleInfo.parentsNames)) {
        for (const name of result.lifestyleInfo.parentsNames as string[]) {
          if (name && typeof name === "string" && name.trim().length >= 2) {
            allLegacyToMigrate.push({ name: name.trim(), rel: "والد/والدة" });
          }
        }
      }
      if (typeof result.lifestyleInfo.partnerName === "string" && result.lifestyleInfo.partnerName.trim().length >= 2) {
        allLegacyToMigrate.push({ name: result.lifestyleInfo.partnerName.trim(), rel: "زوج/زوجة" });
      }
      if (Array.isArray(result.lifestyleInfo.petNames)) {
        for (const name of result.lifestyleInfo.petNames as string[]) {
          if (name && typeof name === "string" && name.trim().length >= 2) {
            allLegacyToMigrate.push({ name: name.trim(), rel: "حيوان أليف" });
          }
        }
      }

      for (const item of allLegacyToMigrate) {
        try {
          await db.insert(userContacts).values({
            userId,
            userType,
            name: item.name,
            relation: item.rel,
            contactType: "personal",
            isSilenced: false,
          }).catch(() => {});
        } catch {}
      }

      result.aiInferredAttributes.contactsMigratedAll = true;
      try {
        await db.update(userProfiles).set({
          aiInferredAttributes: result.aiInferredAttributes as any,
        }).where(and(eq(userProfiles.userId, userId), eq(userProfiles.userType, userType)));
      } catch {}
    }

    // Fetch user contacts (Single Source of Truth)
    const contacts = await db
      .select({
        name: userContacts.name,
        relationship: userContacts.relation,
        isSilenced: userContacts.isSilenced,
        contactType: userContacts.contactType,
        businessId: userContacts.businessId,
      })
      .from(userContacts)
      .where(and(eq(userContacts.userId, userId), eq(userContacts.userType, userType)))
      .limit(100);
      
    result.aiInferredAttributes.knownPeople = contacts as any;
    result.lifestyleInfo.dynamicContacts = contacts.map(c => ({
      name: c.name,
      relationship: c.relationship,
      rawRelationship: c.relationship,
      isSilenced: c.isSilenced,
    })) as any;

    // Clear legacy arrays in memory so buildPersonalContext() ONLY sees user_contacts table
    result.lifestyleInfo.regularContacts = [];
    result.lifestyleInfo.childrenNames = [];
    result.lifestyleInfo.siblingsNames = [];
    result.lifestyleInfo.parentsNames = [];
    result.lifestyleInfo.partnerName = undefined;
    result.lifestyleInfo.petNames = [];
    
    // Fetch latest learning events for context injection.
    const events = await db
      .select({
        eventType: profileLearningEvents.eventType,
        metadata: profileLearningEvents.metadata,
      })
      .from(profileLearningEvents)
      .where(and(eq(profileLearningEvents.userId, userId), eq(profileLearningEvents.userType, userType)))
      .orderBy(desc(profileLearningEvents.createdAt))
      .limit(5);

    // Kept beside the spending behaviour, not inside it: a save writes the behaviour back.
    result.aiInferredAttributes.spendingBehavior = storedSpendingBehavior(
      result.aiInferredAttributes.spendingBehavior,
    );
    result.aiInferredAttributes.recentLearningEvents = events.map((e) => {
      const meta =
        e.metadata && typeof e.metadata === "object"
          ? JSON.stringify(e.metadata).slice(0, 160)
          : "";
      return `${e.eventType}${meta ? `: ${meta}` : ""}`;
    });
  } catch(err) {
    log.error({ err, event: "profile.context.failed", userId }, "Could not load the profile's extra context");
  }

  log.debug(
    {
      event: "profile.read",
      userId,
      hasRow: !!row,
      storedAnswers: row?.onboardingAnswers ? Object.keys(row.onboardingAnswers).length : 0,
      answers: Object.keys(result.onboardingAnswers).length,
    },
    "Profile read",
  );
  return result;
}

export async function saveSmartProfile(
  userId: number,
  userType: string,
  profile: SmartUserProfile,
): Promise<void> {
  const { db } = await import("../queries/connection");
  const { sql: sqlTag } = await import("drizzle-orm");

  const monthlyIncome = toNumber(profile.financialInfo.averageMonthlyIncome);
  const financialGoal =
    typeof profile.financialInfo.primaryGoal === "string"
      ? profile.financialInfo.primaryGoal
      : profile.legacy.financialGoal;
  const financialPersonality =
    typeof profile.aiInferredAttributes.financialPersonality === "string"
      ? profile.aiInferredAttributes.financialPersonality
      : profile.legacy.financialPersonality;

  // Explicitly serialize ALL JSON fields — columns are longtext, not json type
  const onboardingJson = JSON.stringify(profile.onboardingAnswers || {});
  const basicJson = JSON.stringify(profile.basicInfo || {});
  const financialJson = JSON.stringify(profile.financialInfo || {});
  const lifestyleJson = JSON.stringify(profile.lifestyleInfo || {});
  const inferred: Record<string, unknown> = { ...(profile.aiInferredAttributes || {}) };
  for (const key of READ_ONLY_INFERRED_KEYS) delete inferred[key];
  if ("spendingBehavior" in inferred) inferred.spendingBehavior = storedSpendingBehavior(inferred.spendingBehavior);
  const inferredJson = JSON.stringify(inferred);
  const prefsJson = JSON.stringify(profile.preferences || {});
  const completed = profile.profileCompleted ? 1 : 0;

  try {
    // Use raw SQL with parameterized values — 100% reliable regardless of column types
    await db.execute(
      sqlTag`INSERT INTO user_profiles
        (user_id, user_type, monthly_income, financial_goal, financial_personality,
         profile_completed, onboarding_answers, basic_info, financial_info,
         lifestyle_info, ai_inferred_attributes, preferences, avatar_id,
         profile_version, last_ai_refresh_at)
        VALUES
        (${userId}, ${userType}, ${monthlyIncome}, ${financialGoal}, ${financialPersonality},
         ${completed}, ${onboardingJson}, ${basicJson}, ${financialJson},
         ${lifestyleJson}, ${inferredJson}, ${prefsJson}, ${profile.avatarId},
         ${SMART_PROFILE_VERSION}, ${profile.lastAiRefreshAt ?? null})
        ON DUPLICATE KEY UPDATE
          monthly_income = VALUES(monthly_income),
          financial_goal = VALUES(financial_goal),
          financial_personality = VALUES(financial_personality),
          profile_completed = VALUES(profile_completed),
          onboarding_answers = VALUES(onboarding_answers),
          basic_info = VALUES(basic_info),
          financial_info = VALUES(financial_info),
          lifestyle_info = VALUES(lifestyle_info),
          ai_inferred_attributes = VALUES(ai_inferred_attributes),
          preferences = VALUES(preferences),
          avatar_id = VALUES(avatar_id),
          profile_version = VALUES(profile_version),
          last_ai_refresh_at = VALUES(last_ai_refresh_at)`,
    );
    log.info(
      {
        event: "profile.saved",
        userId,
        answers: Object.keys(profile.onboardingAnswers).length,
        completed: profile.profileCompleted,
      },
      "Profile saved",
    );
  } catch (err) {
    log.error({ err, event: "profile.save.failed", userId }, "Profile save failed; trying the legacy columns");

    // Fallback: try saving just the legacy columns
    try {
      await db
        .insert(userProfiles)
        .values({
          userId,
          userType,
          monthlyIncome:
            monthlyIncome === null ? undefined : monthlyIncome.toString(),
          financialGoal,
          financialPersonality,
          profileCompleted: profile.profileCompleted,
          onboardingAnswers: profile.onboardingAnswers,
        })
        .onDuplicateKeyUpdate({
          set: {
            monthlyIncome:
              monthlyIncome === null ? undefined : monthlyIncome.toString(),
            financialGoal,
            financialPersonality,
            profileCompleted: profile.profileCompleted,
            onboardingAnswers: profile.onboardingAnswers,
          },
        });
      log.warn({ event: "profile.save.legacy", userId }, "Profile saved to the legacy columns only; its JSON was not saved");
    } catch (legacyErr) {
      log.error({ err: legacyErr, event: "profile.save.legacy_failed", userId }, "Legacy profile save failed too");
      throw err;
    }
  }
}

/**
 * Auto-repair: add missing JSON columns to user_profiles if they don't exist.
 */
export async function updateSmartProfile(
  userId: number,
  userType: string,
  patch: SmartProfilePatch,
): Promise<SmartUserProfile> {
  const current = await getSmartProfile(userId, userType);
  const next = mergeSmartProfilePatch(current, patch);

  // Single source of truth for payday: financialInfo.salaryDay + hasFixedSalary.
  // Older builds write preferences.salaryDay only; mirror either direction so
  // Calendar, Stats, Coach, AI reports and Money Preferences never disagree.
  const patchedFinancialPayday =
    patch.financialInfo !== undefined &&
    ("salaryDay" in patch.financialInfo || "hasFixedSalary" in patch.financialInfo);
  const patchedPrefPayday =
    patch.preferences !== undefined && "salaryDay" in patch.preferences;

  if (patchedPrefPayday && !patchedFinancialPayday) {
    const rawDay = patch.preferences?.salaryDay;
    const day = rawDay === null || rawDay === "" ? 0 : Number(rawDay);
    const fixed = Number.isInteger(day) && day >= 1 && day <= 31;
    next.financialInfo.hasFixedSalary = fixed;
    next.financialInfo.salaryDay = fixed ? day : null;
    next.preferences.salaryDay = fixed ? day : null;
  } else if (patchedFinancialPayday) {
    const hasFixed = next.financialInfo.hasFixedSalary;
    const day = Number(next.financialInfo.salaryDay);
    if (hasFixed === false || !Number.isInteger(day) || day < 1 || day > 31) {
      next.financialInfo.hasFixedSalary = false;
      next.financialInfo.salaryDay = null;
      next.preferences.salaryDay = null;
    } else {
      next.financialInfo.hasFixedSalary = true;
      next.financialInfo.salaryDay = day;
      next.preferences.salaryDay = day;
    }
  }

  // Sync: when profile is edited directly, mark corresponding onboarding questions as answered
  if (patch.financialInfo || patch.lifestyleInfo || patch.basicInfo || patchedPrefPayday) {
    next.onboardingAnswers = syncOnboardingAnswersFromProfile(next);
    if (PROFILE_FIELD_KEYS.every((key) => Boolean(next.onboardingAnswers[key]))) {
      next.profileCompleted = true;
    }
  }

  await saveSmartProfile(userId, userType, next);
  return next;
}

/**
 * Derive onboarding answer state from the structured profile fields.
 * Ensures if a user edits their profile directly, the onboarding engine
 * knows those questions are already answered and won't re-ask them.
 */
function syncOnboardingAnswersFromProfile(
  profile: SmartUserProfile,
): Record<string, OnboardingAnswer> {
  const answers = { ...profile.onboardingAnswers };
  const now = new Date().toISOString();
  const fi = profile.financialInfo as Record<string, any>;
  const li = profile.lifestyleInfo as Record<string, any>;
  const bi = profile.basicInfo as Record<string, any>;

  function markAnswered(key: string, value: unknown) {
    if (
      value !== null &&
      value !== undefined &&
      value !== "" &&
      value !== false
    ) {
      if (!answers[key]) {
        answers[key] = {
          value,
          skipped: false,
          answeredAt: now,
          updatedAt: now,
        };
      } else {
        answers[key] = { ...answers[key], value, updatedAt: now };
      }
    }
  }

  // Financial
  if (fi.averageMonthlyIncome)
    markAnswered("income_level", fi.averageMonthlyIncome);
  if (Array.isArray(fi.incomeSources) && fi.incomeSources.length > 0)
    markAnswered("income_sources", fi.incomeSources);
  if (fi.primaryGoal) markAnswered("app_goal", fi.primaryGoal);
  if (fi.hasFixedSalary && fi.salaryDay) markAnswered("salary_day", fi.salaryDay);
  // "No fixed day" is an answer too (0), so the payday question is not asked again and stays in sync.
  if (fi.hasFixedSalary === false) {
    answers.salary_day = {
      value: 0,
      skipped: false,
      answeredAt: answers.salary_day?.answeredAt ?? now,
      updatedAt: now,
    };
  }
  if (fi.hasDebt !== null && fi.hasDebt !== undefined)
    markAnswered("has_debt", fi.hasDebt);
  if (fi.monthlyDebtPayment)
    markAnswered("debt_monthly", fi.monthlyDebtPayment);

  // Lifestyle
  if (li.hasChildren !== null && li.hasChildren !== undefined)
    markAnswered("children", li.hasChildren);
  if (li.childrenCount) markAnswered("children_count", li.childrenCount);
  if (Array.isArray(li.childrenNames) && li.childrenNames.length > 0)
    markAnswered("children_names", li.childrenNames);
  if (li.livingSituation) markAnswered("living_situation", li.livingSituation);
  if (li.partnerName) markAnswered("partner_name", li.partnerName);
  if (li.housingType) markAnswered("housing_type", li.housingType);
  if (li.monthlyRent) markAnswered("monthly_rent", li.monthlyRent);
  if (Array.isArray(li.supportsOthers) && li.supportsOthers.length > 0)
    markAnswered("supports_others", li.supportsOthers);
  if (li.carOwnership !== null && li.carOwnership !== undefined)
    markAnswered("car_ownership", li.carOwnership);
  if (li.carType) markAnswered("car_type", li.carType);
  if (li.monthlyCarCost) markAnswered("monthly_car_cost", li.monthlyCarCost);
  if (li.hasPets !== null && li.hasPets !== undefined)
    markAnswered("has_pets", li.hasPets);
  if (Array.isArray(li.petNames) && li.petNames.length > 0)
    markAnswered("pet_names", li.petNames);
  if (li.smoking !== null && li.smoking !== undefined)
    markAnswered("smoking", li.smoking);
  if (Array.isArray(li.subscriptions) && li.subscriptions.length > 0)
    markAnswered("subscription_services", li.subscriptions);
  if (Array.isArray(li.regularContacts) && li.regularContacts.length > 0)
    markAnswered("regular_contacts", li.regularContacts);

  // Basic
  if (bi.profession) markAnswered("profession", bi.profession);

  return answers;
}

export function summarizeProfileForAI(profile: SmartUserProfile): string {
  const financialInfo = profile.financialInfo;
  const lifestyleInfo = profile.lifestyleInfo;
  const inferred = profile.aiInferredAttributes;
  const preferences = profile.preferences;

  return [
    `Monthly income: ${financialInfo.averageMonthlyIncome ?? "unknown"}`,
    `Income sources: ${Array.isArray(financialInfo.incomeSources) ? financialInfo.incomeSources.join(", ") : "unknown"}`,
    `Goal: ${financialInfo.primaryGoal ?? "unknown"}`,
    `Has children: ${lifestyleInfo.hasChildren ?? "unknown"}`,
    `Children names: ${Array.isArray(lifestyleInfo.childrenNames) && lifestyleInfo.childrenNames.length > 0 ? lifestyleInfo.childrenNames.join(", ") : "unknown"}`,
    `Partner name: ${lifestyleInfo.partnerName ?? "unknown"}`,
    `Responsible for family: ${lifestyleInfo.responsibleForFamily ?? "unknown"}`,
    `Supports others: ${Array.isArray(lifestyleInfo.supportsOthers) ? lifestyleInfo.supportsOthers.join(", ") : "unknown"}`,
    `Regular contacts: ${Array.isArray(lifestyleInfo.regularContacts) && lifestyleInfo.regularContacts.length > 0 ? lifestyleInfo.regularContacts.join(", ") : "none"}`,
    `Fixed commitments: ${lifestyleInfo.fixedMonthlyCommitments ?? "unknown"}`,
    `Has car: ${lifestyleInfo.carOwnership ?? "unknown"}${lifestyleInfo.carType ? ` (${lifestyleInfo.carType})` : ""}`,
    `Smoker: ${lifestyleInfo.smoking ?? "unknown"}`,
    `Financial stability: ${inferred.financialStability ?? "unknown"}`,
    `Spending behavior: ${storedSpendingBehavior(inferred.spendingBehavior) ?? "unknown"}`,
    `Recent learning: ${Array.isArray(inferred.recentLearningEvents) && inferred.recentLearningEvents.length > 0 ? inferred.recentLearningEvents.join("; ") : "none"}`,
    `Report preference: ${preferences.detailLevel ?? "summary"}`,
  ].join("\n");
}

export async function recordProfileLearningEvent(input: {
  userId: number;
  userType: string;
  eventType: string;
  source?: string;
  previousAttributes?: Record<string, unknown>;
  newAttributes?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const { db } = await import("../queries/connection");
  await db
    .insert(profileLearningEvents)
    .values({
      userId: input.userId,
      userType: input.userType,
      eventType: input.eventType,
      source: input.source || "backend",
      previousAttributes: input.previousAttributes || {},
      newAttributes: input.newAttributes || {},
      metadata: input.metadata || {},
    })
    .catch(() => {});
}

/**
 * Helper to clean and parse candidate dynamic contact name and relationship.
 * Strips clarification prefixes, resolves suffixes, decouples compound answers,
 * and validates the name and relationship to avoid database profile corruption.
 */
export function cleanNameAndRelationship(
  name: string,
  relationship?: string | null,
): { name: string | null; relationship: string | null } {
  let cleanName = name.trim();
  let cleanRel = (relationship ?? "").trim();

  // Strip common clarification/introductory prefixes from both name and relationship
  const prefixesToStrip = [
    /^الناس\s+دول\s+/,
    /^الناس\s+/,
    /^دول\s+/,
    /^الاشخاص\s+/,
    /^الأشخاص\s+/,
    /^التوضيح\s*:\s*/,
    /^التوضيح\s+/,
    /^توضيح\s+/,
    /^مين\s+/,
    /^يا\s+عم\s+/,
    /^يا\s+/,
    /^هو\s+/,
    /^هي\s+/,
    /^هم\s+/,
    /^احنا\s+/,
    /^يكون\s+/,
    /^تكون\s+/,
    /^بيقولي\s+/,
    /^بيقول\s+لي\s+/,
    /^بيقول\s+/,
  ];

  for (const regex of prefixesToStrip) {
    cleanName = cleanName.replace(regex, "");
    cleanRel = cleanRel.replace(regex, "");
  }

  cleanName = cleanName.trim();
  cleanRel = cleanRel.trim();

  // Strip category paths if the AI/Fallback returned them as relationships (e.g., 'أصدقاء/علي صاحبك' -> 'علي صاحبك')
  if (cleanRel.includes("/")) {
    const parts = cleanRel.split("/");
    cleanRel = parts[parts.length - 1].trim();
  }

  // Strip the name itself from the relationship if it's mixed in (e.g., name='علي', rel='علي صاحبك' -> rel='صاحبك')
  if (cleanName && cleanRel.includes(cleanName) && cleanRel !== cleanName) {
    cleanRel = cleanRel.replace(cleanName, "").trim();
  }

  // If the cleanName itself is a relationship term, reject it as a person name!
  const compName = cleanName
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .toLowerCase();

  const relationWords = [
    "صاحبي", "صاحبتي", "صحبتي", "صديقي", "صديقتي",
    "اخويا", "أخويا", "اختي", "أختي", "امي", "أمي",
    "ابويا", "أبويا", "بابا", "ماما", "مراتي", "جوزي",
    "بنتي", "ابني", "سواق", "بواب", "شغال", "شغالة",
    "سواقين", "موظف", "مدير", "زميل", "زميلي", "زميلتي",
    "صاحب", "صديق", "اخ", "أخ", "اخت", "أخت", "اب", "أب",
    "ام", "أم", "ابن", "بنت", "زوج", "زوجة", "جوز", "مرات"
  ];

  const noisyNames = [
    "الناس", "الناس دول", "حد", "واحد", "واحدة", "واحده", "شخص", "شخص معروف", "عام", "من غير اسم"
  ];

  if (noisyNames.includes(compName) || noisyNames.includes(cleanName.toLowerCase().trim())) {
    return { name: null, relationship: null };
  }

  // If the cleanName itself is a relationship term (e.g. "أمي", "صاحبي"), users often use this as the actual name.
  if (relationWords.includes(compName) || isRelationshipTerm(compName)) {
    const { normalized } = normalizeRelationship(cleanName);
    if (!cleanRel || cleanRel === "شخص" || cleanRel === "شخص معروف" || cleanRel === cleanName) {
       cleanRel = normalized;
    }
  }

  // If cleanName contains a relationship suffix (e.g. "سلمى أختي"), parse it
  const parsed = parseNameAndRelationship(cleanName, cleanRel || "تحويلات");
  if (parsed.name && parsed.name !== "شخص" && parsed.relationship !== "شخص معروف") {
    cleanName = parsed.name;
    if (!cleanRel || cleanRel === "شخص معروف" || cleanRel === "قريب" || cleanRel === "شخص") {
      cleanRel = parsed.relationship;
    }
  }

  // If the relationship is compound/lists multiple people, parse specific relationship for cleanName
  if (
    cleanRel.includes("،") ||
    cleanRel.includes(",") ||
    cleanRel.includes(";") ||
    cleanRel.includes("؛") ||
    cleanRel.includes(" و ")
  ) {
    // Wrap inside parentheses to leverage extractExplicitPeopleContext
    const parenthesized = `(${cleanRel})`;
    const parsedPeople = extractExplicitPeopleContext(parenthesized);
    
    // Normalize cleanName for robust matching (ignore spaces & standard letters)
    const normClean = cleanName.replace(/\s+/g, "").replace(/[إأآٱ]/g, "ا").replace(/[ىي]/g, "ي").replace(/ة/g, "ه").toLowerCase().trim();
    
    // Find if cleanName is in the parsed people
    const match = parsedPeople.find((p) => {
      if (!p.name) return false;
      const normPName = p.name.replace(/\s+/g, "").replace(/[إأآٱ]/g, "ا").replace(/[ىي]/g, "ي").replace(/ة/g, "ه").toLowerCase().trim();
      return normPName.includes(normClean) || normClean.includes(normPName);
    });
    if (match && match.relationship) {
      cleanRel = match.relationship;
    }
  }

  // Double check name validity
  const finalName = cleanPersonName(cleanName);
  if (!finalName || finalName === "شخص" || finalName === "عام") {
    return { name: null, relationship: null };
  }

  return { name: finalName, relationship: cleanRel || null };
}

/**
 * Add a dynamic contact to the user's contacts.
 * Writes ONLY to user_contacts table (Single Source of Truth).
 * getSmartProfile() injects user_contacts into the profile at read time,
 * so buildPersonalContext() always sees fresh data.
 */
export async function addDynamicContact(
  userId: number,
  userType: string,
  name: string,
  relationship?: string | null,
): Promise<{
  isNew: boolean;
  name: string;
  totalContacts: number;
  contactId?: number;
} | null> {
  const cleaned = cleanNameAndRelationship(name, relationship);
  if (!cleaned.name) {
    log.info({ event: "contact.rejected", userId }, "A contact name was rejected as noise");
    return null;
  }

  const cleanName = cleaned.name;
  const cleanRel = cleaned.relationship;
  const normalized = cleanRel ? normalizeRelationship(cleanRel).normalized : null;

  const { db } = await import("../queries/connection");
  const genericTerms = [
    "قريب", "صديق", "موظف", "شخص معروف", "شخص", "قريبتك", "صاحبك", "زميل",
  ];

  try {
    const existing = await db
      .select()
      .from(userContacts)
      .where(and(
        eq(userContacts.userId, userId),
        eq(userContacts.userType, userType),
        eq(userContacts.name, cleanName),
      ))
      .limit(1);

    let matchedRow = existing[0] ?? null;

    if (!matchedRow) {
      const targetKey = foldName(cleanName);
      if (targetKey) {
        const candidates = await db
          .select()
          .from(userContacts)
          .where(and(
            eq(userContacts.userId, userId),
            eq(userContacts.userType, userType),
          ));
        const foldedMatches = candidates.filter((candidate) => foldName(candidate.name) === targetKey);
        if (foldedMatches.length === 1) {
          matchedRow = foldedMatches[0];
        }
      }
    }

    if (matchedRow) {
      if (normalized) {
        const hasSpecific = matchedRow.relation && !genericTerms.includes(matchedRow.relation);
        const isNewGeneric = (cleanRel !== null && genericTerms.includes(cleanRel)) || genericTerms.includes(normalized);

        if (!hasSpecific || !isNewGeneric) {
          await db
            .update(userContacts)
            .set({ relation: normalized })
            .where(eq(userContacts.id, matchedRow.id));
        }
      }
      return { isNew: false, name: matchedRow.name, totalContacts: 0, contactId: matchedRow.id };
    } else {
      await db.insert(userContacts).values({
        userId,
        userType,
        name: cleanName,
        relation: normalized,
        contactType: "personal",
        isSilenced: false,
      });
      const all = await db
        .select({ id: userContacts.id })
        .from(userContacts)
        .where(and(eq(userContacts.userId, userId), eq(userContacts.userType, userType)));
      log.info({ event: "contact.saved", userId }, "Saved a new contact");
      const [created] = await db
        .select({ id: userContacts.id })
        .from(userContacts)
        .where(and(
          eq(userContacts.userId, userId),
          eq(userContacts.userType, userType),
          eq(userContacts.name, cleanName),
        ))
        .orderBy(userContacts.id)
        .limit(1);
      return {
        isNew: true,
        name: cleanName,
        totalContacts: all.length,
        contactId: created?.id,
      };
    }
  } catch (err) {
    log.error({ err, event: "contact.save_failed", userId }, "Could not save a contact");
    return null;
  }
}

/**
 * Silence a contact when the user skips clarification.
 * Creates a silent record so the system never asks about this person again.
 */
export async function silenceContact(
  userId: number,
  userType: string,
  name: string,
): Promise<void> {
  const cleaned = cleanNameAndRelationship(name, "جهة اتصال عامة");
  if (!cleaned.name) {
    log.info({ event: "contact.silence_rejected", userId }, "A contact name to silence was rejected as noise");
    return;
  }

  const cleanName = cleaned.name;
  const { db } = await import("../queries/connection");

  try {
    const existing = await db
      .select()
      .from(userContacts)
      .where(and(
        eq(userContacts.userId, userId),
        eq(userContacts.userType, userType),
        eq(userContacts.name, cleanName),
      ))
      .limit(1);

    if (existing.length > 0) {
      await db
        .update(userContacts)
        .set({ isSilenced: true, relation: "جهة اتصال عامة" })
        .where(eq(userContacts.id, existing[0].id));
    } else {
      await db.insert(userContacts).values({
        userId,
        userType,
        name: cleanName,
        relation: "جهة اتصال عامة",
        contactType: "personal",
        isSilenced: true,
      });
    }

    log.info({ event: "contact.silenced", userId }, "Silenced a contact");
  } catch (err) {
    log.error({ err, event: "contact.silence_failed", userId }, "Could not silence a contact");
  }
}

/**
 * Get all contacts for a user from the user_contacts table.
 */
export async function getUserContacts(
  userId: number,
  userType: string,
): Promise<Array<{
  id: number;
  name: string;
  relation: string | null;
  contactType: string;
  businessId: number | null;
  isSilenced: boolean;
  transactionCount: number;
}>> {
  const { db } = await import("../queries/connection");
  try {
    const rows = await db
      .select({
        id: userContacts.id,
        name: userContacts.name,
        relation: userContacts.relation,
        contactType: userContacts.contactType,
        businessId: userContacts.businessId,
        isSilenced: userContacts.isSilenced,
        transactionCount: userContacts.transactionCount,
      })
      .from(userContacts)
      .where(and(
        eq(userContacts.userId, userId),
        eq(userContacts.userType, userType),
      ));
    return rows.map((r) => ({
      ...r,
      isSilenced: r.isSilenced ?? false,
      transactionCount: r.transactionCount ?? 0,
    }));
  } catch (err) {
    log.error({ err, event: "contact.list_failed", userId }, "Could not list contacts");
    return [];
  }
}
