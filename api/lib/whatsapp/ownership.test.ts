/**
 * WhatsApp sender resolution: only a linked WhatsApp or a phone account whose number was proved matches a sender,
 * and a known account's number writing with a different Meta identity (`bsuid`) is not matched and never overwrites
 * the saved identity.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakeContact {
  userId: number;
  userType: "local" | "oauth";
  bsuid: string | null;
  waNumber: string | null;
  linkedAt: Date | null;
}

interface FakeLocalUser {
  id: number;
  phone: string;
  phoneVerifiedAt: Date | null;
}

const state = vi.hoisted(() => ({
  contacts: [] as FakeContact[],
  localUsers: [] as FakeLocalUser[],
  writes: [] as Array<{ op: string; values: unknown; update?: unknown }>,
}));

vi.mock("../../queries/connection", () => {
  // Inspect Drizzle condition objects by matching column names & literal params via simple query runner.
  // Each query in outbox.ts selects from either whatsapp_contacts or local_users with simple eq/and/isNotNull.
  function evalExpr(expr: unknown, row: Record<string, unknown>): boolean {
    if (!expr || typeof expr !== "object") return true;
    const chunks = (expr as { queryChunks?: unknown[] }).queryChunks;
    if (!Array.isArray(chunks)) return true;

    const flatText = chunks
      .map((c) => {
        if (c && typeof c === "object" && "value" in c && Array.isArray((c as { value: unknown }).value)) {
          return ((c as { value: string[] }).value).join("");
        }
        return "";
      })
      .join(" ")
      .toLowerCase();

    // Handle `and(...)` or parenthesized wrapper SQL chunks
    const subExprs = chunks.filter((c) => c && typeof c === "object" && "queryChunks" in c);
    if (subExprs.length > 0) {
      return subExprs.every((sub) => evalExpr(sub, row));
    }

    // Handle `col is not null`
    if (flatText.includes("is not null")) {
      const col = chunks.find((c) => c && typeof c === "object" && "name" in c) as { name: string } | undefined;
      if (!col) return true;
      const prop = camelOf(col.name);
      return row[prop] !== null && row[prop] !== undefined;
    }

    // Handle `col = param`
    const col = chunks.find((c) => c && typeof c === "object" && "name" in c) as { name: string } | undefined;
    const param = chunks.find((c) => c && typeof c === "object" && "value" in c && !Array.isArray((c as { value: unknown }).value)) as
      | { value: unknown }
      | undefined;
    if (col && param) {
      return row[camelOf(col.name)] === param.value;
    }

    return true;
  }

  function camelOf(col: string): string {
    return col.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
  }

  function tableName(table: unknown): string {
    const sym = Object.getOwnPropertySymbols(table as object).find((s) => s.toString().includes("Name"));
    return sym ? String((table as Record<symbol, unknown>)[sym]) : "";
  }

  const fakeDb = {
    select: () => ({
      from: (table: unknown) => {
        const name = tableName(table);
        let whereExpr: unknown;
        const rows = () => {
          const source: Array<Record<string, unknown>> =
            name === "whatsapp_contacts"
              ? (state.contacts as unknown as Array<Record<string, unknown>>)
              : name === "local_users"
                ? (state.localUsers as unknown as Array<Record<string, unknown>>)
                : [];
          return source.filter((r) => evalExpr(whereExpr, r));
        };
        const chain = {
          where: (expr: unknown) => {
            whereExpr = expr;
            return chain;
          },
          limit: async (n: number) => rows().slice(0, n),
          then: (resolve: (v: unknown) => unknown) => resolve(rows()),
        };
        return chain;
      },
    }),
    insert: (_table: unknown) => ({
      values: (values: Record<string, unknown>) => ({
        onDuplicateKeyUpdate: async ({ set }: { set: Record<string, unknown> }) => {
          state.writes.push({ op: "upsert", values, update: set });
          const existing = state.contacts.find(
            (c) => c.userId === values.userId && c.userType === values.userType,
          );
          if (existing) {
            // If update writes a raw string to bsuid, apply it (mimicking unconditional overwrite).
            if (typeof set.bsuid === "string") {
              existing.bsuid = set.bsuid;
            }
          } else {
            state.contacts.push({
              userId: Number(values.userId),
              userType: values.userType as "local" | "oauth",
              bsuid: (values.bsuid as string | null) ?? null,
              waNumber: (values.waNumber as string | null) ?? null,
              linkedAt: null,
            });
          }
        },
      }),
    }),
  };

  return { getDb: () => fakeDb, db: fakeDb };
});

import { ownerOfSender, recordInbound } from "./outbox";

beforeEach(() => {
  state.contacts.length = 0;
  state.localUsers.length = 0;
  state.writes.length = 0;
});

describe("WhatsApp sender ownership", () => {
  it("ignores a phone account whose number was never proved", async () => {
    state.localUsers.push({ id: 10, phone: "01055550001", phoneVerifiedAt: null });

    const owner = await ownerOfSender({ phone: "201055550001", bsuid: "EG.victim" });
    expect(owner).toBeNull();
  });

  it("matches a phone account whose number was proved when no conflicting identity is on file", async () => {
    state.localUsers.push({ id: 11, phone: "01055550002", phoneVerifiedAt: new Date("2026-10-01T00:00:00Z") });

    const owner = await ownerOfSender({ phone: "201055550002", bsuid: "EG.real" });
    expect(owner).toEqual({ userId: 11, userType: "local" });
  });

  it("refuses a new Meta identity writing from a number whose account already holds a different identity", async () => {
    state.localUsers.push({ id: 12, phone: "01055550003", phoneVerifiedAt: new Date("2026-01-01T00:00:00Z") });
    state.contacts.push({
      userId: 12,
      userType: "local",
      bsuid: "EG.old",
      waNumber: "201055550003",
      linkedAt: new Date("2026-01-01T00:00:00Z"),
    });

    const owner = await ownerOfSender({ phone: "201055550003", bsuid: "EG.new" });
    expect(owner).toBeNull();

    const result = await recordInbound(
      {
        kind: "inbound",
        messageType: "text",
        messageId: "wamid.recycled.1",
        at: new Date(),
        phone: "201055550003",
        bsuid: "EG.new",
        text: "صرفت كام الشهر ده؟",
      },
      null,
    );
    expect(result.known).toBe(false);
    expect(state.contacts[0].bsuid).toBe("EG.old");
  });

  it("refuses a new Meta identity on a verified phone account whose contact holds an earlier identity without waNumber", async () => {
    state.localUsers.push({ id: 13, phone: "01055550004", phoneVerifiedAt: new Date("2026-01-01T00:00:00Z") });
    state.contacts.push({
      userId: 13,
      userType: "local",
      bsuid: "EG.old2",
      waNumber: null,
      linkedAt: null,
    });

    const owner = await ownerOfSender({ phone: "201055550004", bsuid: "EG.new2" });
    expect(owner).toBeNull();
  });

  it("does not attach a sender identity during an explicit link-code message", async () => {
    state.localUsers.push({ id: 14, phone: "01055550005", phoneVerifiedAt: new Date("2026-01-01T00:00:00Z") });

    const result = await recordInbound(
      {
        kind: "inbound",
        messageType: "text",
        messageId: "wamid.link.1",
        at: new Date(),
        phone: "201055550005",
        bsuid: "EG.owner",
        text: "اربط حسابي: ABC234",
      },
      null,
    );
    expect(result.known).toBe(false);
    expect(state.writes).toHaveLength(0);
  });
});
