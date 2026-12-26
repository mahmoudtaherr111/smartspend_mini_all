/**
 * Who may receive a paid plan from a store test purchase (Apple Sandbox / TestFlight or Google Play license test):
 * listed tester and store-reviewer accounts only, configured in `STORE_TEST_ACCOUNTS` or the `store_test_accounts`
 * setting. Each entry may name an account as `local:<id>`, `oauth:<id>`, an email address, or a phone number.
 */
import { eq } from "drizzle-orm";
import { localUsers, users } from "../../../db/schema";
import { db } from "../../queries/connection";
import { env } from "../env";
import { getSystemSettings } from "../settings-cache";
import type { StoreOwner } from "./ledger";

function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  return digits.startsWith("20") && digits.length === 12 ? `0${digits.slice(2)}` : digits;
}

function parseEntries(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[,\n;]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Whether `owner` is listed as an allowed store tester or store reviewer. */
export async function isAllowedTestBuyer(
  owner: StoreOwner,
  reader: Pick<typeof db, "select"> = db,
): Promise<boolean> {
  const settings = await getSystemSettings().catch(() => ({} as Record<string, string>));
  const entries = [...parseEntries(env.STORE_TEST_ACCOUNTS), ...parseEntries(settings.store_test_accounts)];
  if (entries.length === 0) return false;

  const pair = `${owner.userType}:${owner.userId}`.toLowerCase();
  if (entries.some((entry) => entry.toLowerCase() === pair)) return true;

  // Check email / phone entries against the owner's row only when needed.
  const hasContactEntry = entries.some((entry) => !/^(?:local|oauth):\d+$/i.test(entry));
  if (!hasContactEntry) return false;

  if (owner.userType === "oauth") {
    const [row] = await reader.select({ email: users.email }).from(users).where(eq(users.id, owner.userId)).limit(1);
    const email = row?.email?.trim().toLowerCase();
    return Boolean(email && entries.some((entry) => entry.toLowerCase() === email));
  }

  const [row] = await reader
    .select({ phone: localUsers.phone, email: localUsers.email })
    .from(localUsers)
    .where(eq(localUsers.id, owner.userId))
    .limit(1);
  if (!row) return false;
  const email = row.email?.trim().toLowerCase();
  const phone = row.phone ? normalizePhone(row.phone) : "";
  return entries.some((entry) => {
    const lower = entry.toLowerCase();
    if (email && lower === email) return true;
    const digits = normalizePhone(entry);
    return Boolean(phone && digits.length >= 10 && digits === phone);
  });
}
