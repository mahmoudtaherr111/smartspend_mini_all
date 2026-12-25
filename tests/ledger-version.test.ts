// The app loads a person's records again on a return only when their version moved, so each change of what the record
// screens show must move it: entries, and also accounts, people and waiting questions.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../api/queries/connection";
import { expenseRouter } from "../api/expense-router";
import { profileRouter } from "../api/profile-router";
import { walletRouter } from "../api/wallet-router";
import { ledgerVersion } from "../api/lib/ledger-version";
import { addDynamicContact } from "../api/services/user-profile-service";
import { captureMarkers, localUsers, pendingClarifications, userContacts, userWallets } from "../db/schema";

const owner = { userId: 88_973, userType: "local" };
const context = { user: { id: owner.userId, type: "local", role: "user", plan: "free", name: "Synthetic" } } as never;
const wallets = walletRouter.createCaller(context);
const profile = profileRouter.createCaller(context);
const ledger = expenseRouter.createCaller(context);

async function clean() {
  for (const table of [captureMarkers, pendingClarifications, userContacts, userWallets]) {
    await db.delete(table).where(and(eq(table.userId, owner.userId), eq(table.userType, owner.userType)));
  }
  await db.delete(localUsers).where(eq(localUsers.id, owner.userId));
}

describe.runIf(process.env.RUN_DB_INTEGRATION === "1")("the version of a person's records", () => {
  beforeAll(async () => {
    await clean();
    await db.insert(localUsers).values({ id: owner.userId, phone: "syn-version", name: "Synthetic", password: "synthetic" });
  });
  afterAll(clean);

  /** What `change` answers, after checking that it moved this person's version and nobody else's. */
  async function moves<T>(change: () => Promise<T>): Promise<T> {
    const [mine, theirs] = [await ledgerVersion("local", owner.userId), await ledgerVersion("oauth", owner.userId)];
    const answer = await change();
    expect(await ledgerVersion("local", owner.userId)).toBeGreaterThan(mine);
    expect(await ledgerVersion("oauth", owner.userId)).toBe(theirs);
    return answer;
  }

  it("moves when an account is added, looked at, changed or deleted", async () => {
    const { insertId: id } = await moves(() => wallets.createWallet({ name: "بنك", provider: "CIB", balance: "900" }));
    await moves(() => wallets.reviewWallet({ id }));
    await moves(() => wallets.updateWallet({ id, balance: "700" }));
    await moves(() => wallets.deleteWallet({ id }));
  });

  it("moves when a person is added or changed, by the app or by the assistant", async () => {
    const { id } = await moves(() => profile.addContact({ name: "سامح" }));
    await moves(() => profile.updateContact({ id, relation: "صاحبي" }));
    await moves(() => addDynamicContact(owner.userId, owner.userType, "نهى", "أختي"));
    await moves(() => profile.deleteContact({ id }));
  });

  it("moves when a waiting question is let go", async () => {
    const [question] = await db.insert(pendingClarifications).values({ ...owner, originalText: "دفعت لسامح", question: "دفعت كام؟", status: "pending", contextData: {} });
    await moves(() => ledger.dismissClarification({ clarificationId: question.insertId }));
  });
});
