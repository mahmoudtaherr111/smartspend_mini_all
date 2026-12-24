/** Shared financial meaning. Ledger direction, economic kind and inclusion in totals are separate decisions. */
export const MOVEMENT_KINDS = ["spending", "income", "personal_transfer", "loan", "gam3eya", "own_transfer", "cash_transfer", "card_payment", "investment", "refund"] as const;
export type MovementKind = typeof MOVEMENT_KINDS[number];
/** The kinds that move the person's own money: they count in neither spending nor income. */
export const EXCLUDED_KINDS = ["own_transfer", "cash_transfer", "card_payment", "investment"] as const satisfies readonly MovementKind[];
export interface FinancialMovement {
  kind: MovementKind;
  movement: "in" | "out";
  excluded: boolean;
  counterWalletId?: number;
}
/**
 * The columns of `expenses` that say what a row is (`movement_kind`, `movement`, `counter_wallet_id`), written by the
 * ledger writer. The first two are named by every reader, so a query that forgets to select them does not compile.
 */
export interface StoredMovement {
  /** Null for a row saved before kinds were kept, or whose direction nobody knows. */
  movementKind: string | null | undefined;
  movement: string | null | undefined;
  /** The other account of a move between the person's own. */
  counterWalletId?: number | null;
}
/** A row on its way into the ledger: what a client or a reading knows of it, or a stored row with changes. */
export interface MovementInput extends Partial<StoredMovement> {
  type?: string | null;
  amount?: number | string | { toString(): string } | null;
  category?: string | null;
  subCategory?: string | null;
  parsedMetadata?: unknown;
  direction?: string | null;
}
const EXCLUDED = new Set<MovementKind>(EXCLUDED_KINDS);
export function financialMovement(row: StoredMovement): FinancialMovement | null {
  if (!MOVEMENT_KINDS.includes(row.movementKind as MovementKind) || (row.movement !== "in" && row.movement !== "out")) return null;
  const kind = row.movementKind as MovementKind;
  return { kind, movement: row.movement, excluded: EXCLUDED.has(kind), ...(EXCLUDED.has(kind) && row.counterWalletId ? { counterWalletId: row.counterWalletId } : {}) };
}

/** Which way the money of a stored row went; null for an old movement whose direction was never said. */
export function movementOf(row: Pick<StoredMovement, "movement"> & Pick<MovementInput, "type" | "amount">): "in" | "out" | null {
  if (row.type === "income") return "in";
  if (row.type === "expense") return Number(row.amount ?? 0) < 0 ? "in" : "out";
  return row.movement === "in" || row.movement === "out" ? row.movement : null;
}

export function countsInTotals(row: StoredMovement & Pick<MovementInput, "type">): boolean {
  if (row.type !== "income" && row.type !== "expense") return false;
  return !financialMovement(row)?.excluded;
}

/** The totals bucket is shared by rollups and direct readers; it is not the displayed row type. */
export function financialBucket(row: StoredMovement & Pick<MovementInput, "type">): "income" | "expense" | "transfer" | "investment" | "unknown" {
  const financial = financialMovement(row);
  if (financial?.excluded) return financial.kind === "investment" ? "investment" : "transfer";
  return row.type === "income" || row.type === "expense" || row.type === "transfer" || row.type === "investment" ? row.type : "unknown";
}

function inferredKind(row: MovementInput): MovementKind {
  const metadata = row.parsedMetadata && typeof row.parsedMetadata === "object" ? row.parsedMetadata as Record<string, unknown> : {};
  const captured = metadata.capture as { kind?: string } | undefined;
  if (row.type === "expense" && Number(row.amount ?? 0) < 0) return "refund";
  if (row.subCategory === "دين/سلفة") return "loan";
  if (row.subCategory === "جمعية") return "gam3eya";
  if (row.subCategory === "ادخار") return "own_transfer";
  if (captured?.kind === "card_payment") return "card_payment";
  if (["atm_withdrawal", "cash_out", "cash_in", "cash_deposit"].includes(captured?.kind ?? "")) return "cash_transfer";
  if (["سحب ATM", "تحويل نقدي", "كاش", "سحب نقدي / ATM"].includes(row.subCategory ?? "")) return "cash_transfer";
  if (["بين حساباتي", "بين حساباتك", "تحويل بين الحسابات"].includes(row.subCategory ?? "")) return "own_transfer";
  if (row.type === "investment") return "investment";
  if (row.type === "transfer" || row.category === "تحويل") return "personal_transfer";
  return row.type === "income" ? "income" : "spending";
}

/** Direction as clients and readings say it. */
export function movementOfDirection(direction: unknown): "in" | "out" | null {
  return direction === "incoming" || direction === "in" ? "in" : direction === "outgoing" || direction === "out" ? "out" : null;
}

/** Legacy rows with no direction remain unresolved; callers must report them, never guess a migration. */
export function normalizeFinancialMovement(row: MovementInput, explicitKind?: MovementKind): { type: "income" | "expense"; financial: FinancialMovement } | null {
  if (!["income", "expense", "transfer", "investment"].includes(row.type ?? "")) return null;
  const stored = { movementKind: row.movementKind, movement: row.movement, counterWalletId: row.counterWalletId };
  const movement = movementOfDirection(row.direction) ?? movementOfDirection(row.movement) ?? movementOf({ ...row, ...stored });
  if (!movement) return null;
  const previous = financialMovement(stored);
  const previousKind = previous && !["spending", "income"].includes(previous.kind) && !(previous.kind === "refund" && row.type === "income") ? previous.kind : undefined;
  const kind = explicitKind ?? previousKind ?? (row.type === "expense" && movement === "in" ? "refund" : inferredKind(row));
  if ((kind === "income" || kind === "refund") && movement !== "in") return null;
  if (kind === "spending" && movement !== "out") return null;
  const refund = kind === "refund";
  return { type: refund ? "expense" : movement === "in" ? "income" : "expense",
    financial: { kind, movement, excluded: EXCLUDED.has(kind), ...(EXCLUDED.has(kind) && previous?.counterWalletId ? { counterWalletId: previous.counterWalletId } : {}) } };
}

/** The three columns of a row as it is about to be stored: from its canonical movement, or only its direction without one. */
export function movementColumns(row: Pick<MovementInput, "type" | "amount" | "direction">, financial: FinancialMovement | null): { movementKind: MovementKind | null; movement: "in" | "out" | null; counterWalletId: number | null } {
  return {
    movementKind: financial?.kind ?? null,
    movement: financial?.movement ?? movementOf({ type: row.type, amount: row.amount, movement: movementOfDirection(row.direction) }),
    counterWalletId: financial?.excluded ? financial.counterWalletId ?? null : null,
  };
}
