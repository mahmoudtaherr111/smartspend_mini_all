import { db } from "../queries/connection";
import { userWallets, userBusinesses, financialGoals, userContacts } from "../../db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";

export type OwnerUserType = "oauth" | "local";

function isValidUserType(value: unknown): value is OwnerUserType {
  return value === "oauth" || value === "local";
}

/**
 * Validates that a wallet belongs to the specified user.
 * Returns true if the entity exists and belongs to the user, false otherwise.
 */
export async function validateWalletOwnership(
  userId: number,
  walletId: number,
  userType: OwnerUserType,
): Promise<boolean> {
  if (!walletId || typeof walletId !== "number" || walletId <= 0) return false;
  if (!isValidUserType(userType)) return false;
  const [wallet] = await db
    .select({ id: userWallets.id })
    .from(userWallets)
    .where(
      and(
        eq(userWallets.id, walletId),
        eq(userWallets.userId, userId),
        eq(userWallets.userType, userType),
      ),
    )
    .limit(1);
  return Boolean(wallet);
}

/**
 * Validates that a business belongs to the specified user.
 * Returns true if the entity exists and belongs to the user, false otherwise.
 */
export async function validateBusinessOwnership(
  userId: number,
  businessId: number,
  userType: OwnerUserType,
): Promise<boolean> {
  if (!businessId || typeof businessId !== "number" || businessId <= 0) return false;
  if (!isValidUserType(userType)) return false;
  const [business] = await db
    .select({ id: userBusinesses.id })
    .from(userBusinesses)
    .where(
      and(
        eq(userBusinesses.id, businessId),
        eq(userBusinesses.userId, userId),
        eq(userBusinesses.userType, userType),
      ),
    )
    .limit(1);
  return Boolean(business);
}

/**
 * Validates that a financial goal belongs to the specified user.
 * Returns true if the entity exists and belongs to the user, false otherwise.
 */
export async function validateGoalOwnership(
  userId: number,
  goalId: number,
  userType: OwnerUserType,
): Promise<boolean> {
  if (!goalId || typeof goalId !== "number" || goalId <= 0) return false;
  if (!isValidUserType(userType)) return false;
  const [goal] = await db
    .select({ id: financialGoals.id })
    .from(financialGoals)
    .where(
      and(
        eq(financialGoals.id, goalId),
        eq(financialGoals.userId, userId),
        eq(financialGoals.userType, userType),
      ),
    )
    .limit(1);
  return Boolean(goal);
}

/**
 * Validates that a contact belongs to the specified user.
 * Returns true if the entity exists and belongs to the user, false otherwise.
 */
export async function validateContactOwnership(
  userId: number,
  contactId: number,
  userType: OwnerUserType,
): Promise<boolean> {
  if (!contactId || typeof contactId !== "number" || contactId <= 0) return false;
  if (!isValidUserType(userType)) return false;
  const [contact] = await db
    .select({ id: userContacts.id })
    .from(userContacts)
    .where(
      and(
        eq(userContacts.id, contactId),
        eq(userContacts.userId, userId),
        eq(userContacts.userType, userType),
      ),
    )
    .limit(1);
  return Boolean(contact);
}

export type AssertEntityOwnershipParams = {
  userId: number;
  userType: OwnerUserType;
  walletId?: number | null;
  businessId?: number | null;
  linkedGoalId?: number | null;
  contactId?: number | null;
};

/**
 * Asserts ownership of all supplied entity IDs against the user.
 * Throws TRPCError FORBIDDEN if any specified entity does not belong to the user.
 */
export async function assertEntityOwnership(params: AssertEntityOwnershipParams): Promise<void> {
  const { userId, userType, walletId, businessId, linkedGoalId, contactId } = params;
  if (!isValidUserType(userType)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Unauthorized entity access",
    });
  }

  if (walletId && walletId > 0) {
    const isOwner = await validateWalletOwnership(userId, walletId, userType);
    if (!isOwner) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Unauthorized entity access",
      });
    }
  }

  if (businessId && businessId > 0) {
    const isOwner = await validateBusinessOwnership(userId, businessId, userType);
    if (!isOwner) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Unauthorized entity access",
      });
    }
  }

  if (linkedGoalId && linkedGoalId > 0) {
    const isOwner = await validateGoalOwnership(userId, linkedGoalId, userType);
    if (!isOwner) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Unauthorized entity access",
      });
    }
  }

  if (contactId && contactId > 0) {
    const isOwner = await validateContactOwnership(userId, contactId, userType);
    if (!isOwner) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Unauthorized entity access",
      });
    }
  }
}

/**
 * High-performance batched ownership validator for multiple entity references.
 * Resolves all IDs across wallets, businesses, contacts, and goals in single batched queries.
 */
export async function assertBatchEntityOwnership(
  userId: number,
  userType: OwnerUserType,
  entities: {
    walletIds?: number[];
    businessIds?: number[];
    contactIds?: number[];
    goalIds?: number[];
  },
): Promise<void> {
  if (!isValidUserType(userType)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Unauthorized entity access",
    });
  }

  const explicitWalletIds = [...new Set((entities.walletIds || []).filter((id) => id > 0))];
  if (explicitWalletIds.length > 0) {
    const foundWallets = await db
      .select({ id: userWallets.id })
      .from(userWallets)
      .where(
        and(
          inArray(userWallets.id, explicitWalletIds),
          eq(userWallets.userId, userId),
          eq(userWallets.userType, userType),
        ),
      );
    const validSet = new Set(foundWallets.map((w) => w.id));
    for (const reqId of explicitWalletIds) {
      if (!validSet.has(reqId)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Unauthorized entity access",
        });
      }
    }
  }

  const explicitBusinessIds = [...new Set((entities.businessIds || []).filter((id) => id > 0))];
  if (explicitBusinessIds.length > 0) {
    const foundBusinesses = await db
      .select({ id: userBusinesses.id })
      .from(userBusinesses)
      .where(
        and(
          inArray(userBusinesses.id, explicitBusinessIds),
          eq(userBusinesses.userId, userId),
          eq(userBusinesses.userType, userType),
        ),
      );
    const validSet = new Set(foundBusinesses.map((b) => b.id));
    for (const reqId of explicitBusinessIds) {
      if (!validSet.has(reqId)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Unauthorized entity access",
        });
      }
    }
  }

  const explicitContactIds = [...new Set((entities.contactIds || []).filter((id) => id > 0))];
  if (explicitContactIds.length > 0) {
    const foundContacts = await db
      .select({ id: userContacts.id })
      .from(userContacts)
      .where(
        and(
          inArray(userContacts.id, explicitContactIds),
          eq(userContacts.userId, userId),
          eq(userContacts.userType, userType),
        ),
      );
    const validSet = new Set(foundContacts.map((c) => c.id));
    for (const reqId of explicitContactIds) {
      if (!validSet.has(reqId)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Unauthorized entity access",
        });
      }
    }
  }

  const explicitGoalIds = [...new Set((entities.goalIds || []).filter((id) => id > 0))];
  if (explicitGoalIds.length > 0) {
    const foundGoals = await db
      .select({ id: financialGoals.id })
      .from(financialGoals)
      .where(
        and(
          inArray(financialGoals.id, explicitGoalIds),
          eq(financialGoals.userId, userId),
          eq(financialGoals.userType, userType),
        ),
      );
    const validSet = new Set(foundGoals.map((g) => g.id));
    for (const reqId of explicitGoalIds) {
      if (!validSet.has(reqId)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Unauthorized entity access",
        });
      }
    }
  }
}
