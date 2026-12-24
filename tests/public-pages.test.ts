/** The pages a person opens without the app, against a migrated MySQL (npm run test:db). */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { hashPassword } from "../api/local-auth-utils";
import { registerPublicPages } from "../api/public-pages";
import { db } from "../api/queries/connection";
import { aiProviders, expenses, localUsers, sessions } from "../db/schema";

const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");
const phone = "01055550552";
const app = new Hono();
registerPublicPages(app, () => "127.0.0.9");

const accounts = () => db.select({ id: localUsers.id }).from(localUsers).where(eq(localUsers.phone, phone));
const send = (fields: Record<string, string>, query = "") =>
  app.request(`/delete-account${query}`, { method: "POST", body: new URLSearchParams(fields) });

async function clean() {
  if (process.env.RUN_DB_INTEGRATION !== "1") return;
  await db.delete(aiProviders).where(eq(aiProviders.slug, "public-page-test"));
  for (const { id } of await accounts()) {
    await db.delete(expenses).where(eq(expenses.userId, id));
    await db.delete(sessions).where(eq(sessions.userId, id));
    await db.delete(localUsers).where(eq(localUsers.id, id));
  }
}

describe("the public pages", () => {
  beforeEach(async () => {
    await clean();
    if (process.env.RUN_DB_INTEGRATION !== "1") return;
    await db.insert(localUsers).values({ phone, password: await hashPassword("right-password"), name: "WEB DELETE" } as never);
  });
  afterAll(clean);

  itWithDatabase("tells who reads what people send, in both languages, naming the companies set up now", async () => {
    await db.insert(aiProviders).values({ slug: "public-page-test", displayName: "Invented AI <b>", baseUrl: "https://example.test", apiKeyEncrypted: "x" });
    const arabic = await app.request("/privacy");
    expect(arabic.status).toBe(200);
    const text = await arabic.text();
    expect(text).toContain('dir="rtl"');
    expect(text).toContain("Google (Gemini)");
    expect(text).toContain("Invented AI &lt;b&gt;");
    expect(text).not.toContain("<script");
    const english = await (await app.request("/privacy?lang=en")).text();
    expect(english).toContain("Google (Gemini)");
    expect(english.replace('lang="ar">العربية', "")).not.toMatch(/[\u0600-\u06FF]/);
    for (const path of ["/terms", "/terms?lang=en", "/delete-account", "/delete-account?lang=en"]) {
      expect((await app.request(path)).status, path).toBe(200);
    }
  });

  itWithDatabase("deletes the account only with its password and the phrase", async () => {
    const [{ id }] = await accounts();
    const fields = { kind: "phone", phone, password: "right-password", confirmation: "احذف حسابي" };
    const unsure = await send({ ...fields, confirmation: "تمام" });
    expect(unsure.status).toBe(400);
    const wrong = await send({ ...fields, password: "wrong-password" }, "?lang=en");
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain("Wrong phone number or password");
    expect(await accounts()).toHaveLength(1);

    const done = await send(fields);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("اتمسح حسابك");
    expect(await accounts()).toHaveLength(0);
    expect(await db.select().from(sessions).where(eq(sessions.userId, id))).toHaveLength(0);
  });

  itWithDatabase("deletes no Google account without its own session", async () => {
    const answer = await send({ kind: "google", confirmation: "احذف حسابي" });
    expect(answer.status).toBe(400);
  });
});
