/** SQL view of the shared financial bucket, for direct queries that do not use daily rollups. */
import { gte, lt, sql, type SQL } from "drizzle-orm";
import { expenses } from "../../db/schema";
import { businessRangeEnd, parseBusinessInstant } from "../lib/app-time";
import { EXCLUDED_KINDS, type MovementKind } from "../../contracts/ledger-movement";

/** The entries from `startDate` to `endDate`, both as a client writes them; a day without a time is the whole Cairo day. */
export function ledgerDateRange(range: { startDate?: string; endDate?: string } | undefined): SQL[] {
  return [
    ...(range?.startDate ? [gte(expenses.date, parseBusinessInstant(range.startDate))] : []),
    ...(range?.endDate ? [lt(expenses.date, businessRangeEnd(range.endDate))] : []),
  ];
}

/** Standing follows the stored kind; the display names speak only for a row saved before kinds were kept. */
export function economicKindSql(kind: MovementKind, legacyCategory: string, legacySubCategory: string) {
  return sql`(${expenses.movementKind} <=> ${kind}
    OR (${expenses.movementKind} IS NULL AND ${expenses.category} = ${legacyCategory} AND COALESCE(${expenses.subCategory}, '') = ${legacySubCategory}))`;
}

const inExcludedKinds = sql`${expenses.movementKind} IN (${sql.join(EXCLUDED_KINDS.map((kind) => sql`${kind}`), sql`, `)})`;
export const ledgerBucketSql = sql<string>`CASE WHEN ${expenses.movementKind} = 'investment' THEN 'investment'
  WHEN ${inExcludedKinds} THEN 'transfer' ELSE ${expenses.type} END`;
export const spendingRowSql = sql`${ledgerBucketSql} = 'expense'`;

/** The moves whose other side is one of the person's accounts: a range of `expenses_owner_movement_idx` for each kind. */
export function countedInWalletSql(walletId: number): SQL {
  return sql`(${inExcludedKinds} AND ${expenses.counterWalletId} = ${walletId})`;
}
