/**
 * A question about a person, against MySQL: the entries the real writer filed under a name are found by that name
 * however it is typed, and a name that is not recorded is never answered with someone else's money (decision 0103).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "../api/queries/connection";
import { businessDateKey } from "../api/lib/app-time";
import { getPersonTotal, listPersonNames } from "../api/services/finance-semantic-layer/resolvers";
import { bumpFinanceCacheGen } from "../api/services/finance-semantic-layer/cache";
import { addDynamicContact, contactNamed } from "../api/services/user-profile-service";
import { expenses, userContacts } from "../db/schema";

const user = { userId: 88_731, userType: "local" as const };
/** The same id under the other kind of account: another person entirely. */
const twin = { userId: 88_731, userType: "oauth" as const };

async function clean() {
  for (const owner of [user, twin]) {
    await db.delete(expenses).where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType)));
    await db.delete(userContacts).where(and(eq(userContacts.userId, owner.userId), eq(userContacts.userType, owner.userType)));
    await bumpFinanceCacheGen(owner.userId, owner.userType);
  }
}

async function person(name: string, amount: number, over: Partial<typeof userContacts.$inferInsert> = {}, owner: typeof user | typeof twin = user) {
  const [made] = await db.insert(userContacts).values({ ...owner, name, contactType: "personal", isSilenced: false, ...over });
  await db.insert(expenses).values({ ...owner, type: "expense", amount: amount.toFixed(2), category: "أصدقاء", subCategory: name, description: "تجربة", source: "manual",
    status: "confirmed", movement: "out", date: new Date(`${businessDateKey()}T10:00:00Z`), contactId: made.insertId });
  await bumpFinanceCacheGen(owner.userId, owner.userType);
  return made.insertId;
}

const asked = async (name: string, owner: typeof user | typeof twin = user) => {
  const total = await getPersonTotal(owner, name, { period: "today" });
  return total && { name: total.name, spent: total.totalExpense };
};

describe.runIf(process.env.RUN_DB_INTEGRATION === "1")("a person asked about by name", () => {
  beforeAll(async () => {
    await clean();
    await person("علي", 700);
    await person("منى", 300);
    await person("مؤمن", 100);
    await person("وائل", 110);
    await person("فؤاد", 120);
    await person("عبد الرحمن", 130);
    await person("كريم حسن", 140);
    await person("أم علي", 141);
    await person("أبو مازن", 142);
    await person("الشيخ علي", 143);
    await person("الحاج محمود", 144);
    await person("دكتور طارق", 145);
    await person("شيماء", 150, { aliases: ["شوشو"] });
    await person("محمد", 160, { relation: "أخ" });
    await person("محمد صاحبك", 170, { relation: "صديق" });
    await person("علياء", 999, {}, twin);
  });
  afterAll(clean);

  it.each(["علياء", "عليا", "أم حسين", "ابو علي", "على مراد", "منير", "كريم سعيد"])("«%s» is nobody recorded, not someone whose name is part of it", async (name) => {
    expect(await asked(name)).toBeNull();
  });

  it.each(["أم", "ام", "أبو", "ابو", "عبد", "الشيخ", "شيخ", "الحاج", "حاج", "دكتور", "الدكتور"])(
    "bare kunya or title «%s» does not resolve to a multi-word contact",
    async (name) => {
      expect(await asked(name)).toBeNull();
    },
  );

  it.each([
    ["علي", "علي", 700], ["على", "علي", 700], ["لعلي", "علي", 700], ["منى", "منى", 300], ["مني", "منى", 300],
    ["عبدالرحمن", "عبد الرحمن", 130], ["كريم", "كريم حسن", 140], ["شوشو", "شيماء", 150],
    ["أم علي", "أم علي", 141], ["أبو مازن", "أبو مازن", 142], ["الشيخ علي", "الشيخ علي", 143],
    ["الحاج محمود", "الحاج محمود", 144], ["دكتور طارق", "دكتور طارق", 145],
    ["محمد", "محمد", 160], ["محمد أخويا", "محمد", 160], ["محمد صاحبي", "محمد صاحبك", 170],
  ])("«%s» is «%s»", async (name, recorded, spent) => {
    expect(await asked(name)).toEqual({ name: recorded, spent });
  });

  it.each([["مومن", "مؤمن", 100], ["وايل", "وائل", 110], ["فواد", "فؤاد", 120]])("«%s» finds the «%s» its entries are saved under", async (typed, recorded, spent) => {
    expect((await contactNamed(user.userId, user.userType, typed))?.name).toBe(recorded);
    expect(await asked(typed)).toEqual({ name: recorded, spent });
  });

  it("reads the owner's people only, and keeps two people of one spelling apart", async () => {
    expect(await asked("علياء", twin)).toEqual({ name: "علياء", spent: 999 });
    expect(await listPersonNames(twin)).toEqual(["علياء"]);
    const second = await person("على", 50);
    expect(await asked("على")).toEqual({ name: "على", spent: 50 });
    expect(await asked("علي")).toEqual({ name: "علي", spent: 700 });
    expect((await contactNamed(user.userId, user.userType, "على"))?.id).toBe(second);
  });

  it("finds a person added by one spelling when asked by another, without adding a second one", async () => {
    const saved = await addDynamicContact(user.userId, user.userType, "رؤوف");
    expect(await addDynamicContact(user.userId, user.userType, "رووف")).toMatchObject({ isNew: false, contactId: saved!.contactId });
    expect(await asked("رووف")).toEqual({ name: "رؤوف", spent: 0 });
  });
});
