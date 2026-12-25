import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseBusyError, askingFirst, askingFor, fairTurns, limitPool } from "./limits";

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Takes a turn for an account and notes when it came. */
function lineOf(size: number, perAccount: number) {
  const line = fairTurns(size, perAccount);
  const served: string[] = [];
  const held: Array<{ name: string; done: () => void }> = [];
  const ask = (name: string, counted = true, waitMs = 0) =>
    line.take(waitMs, name === "first" ? { first: true } : { account: name }, counted).then((done) => {
      served.push(name);
      held.push({ name, done });
    });
  return { line, served, ask, done: async (count = 1) => { for (const one of held.splice(0, count)) one.done(); await settle(); } };
}

describe("a fair wait for the database", () => {
  afterEach(() => void vi.useRealTimers());

  it("serves the accounts in a circle, however many statements one of them has waiting", async () => {
    const { served, ask, done } = lineOf(1, 1);
    void ask("a");
    for (let i = 0; i < 5; i++) void ask("a");
    void ask("b");
    void ask("c");
    await settle();
    for (let i = 0; i < 4; i++) await done();
    expect(served).toEqual(["a", "a", "b", "c", "a"]);
  });

  it("serves each statement of somebody not signed in as one more person, not as one crowd", async () => {
    const { line, served, ask, done } = lineOf(1, 1);
    void ask("a");
    const visitors = [1, 2, 3].map(() => line.take(0, undefined, true));
    void ask("b");
    await settle();
    await done();
    for (const visitor of visitors) (await visitor)();
    await settle();
    expect(served).toEqual(["a", "b"]);
  });

  it("finds out whose request it is before anything else that waits", async () => {
    const { served, ask, done } = lineOf(1, 1);
    void ask("a");
    void ask("b");
    void ask("first");
    await settle();
    await done();
    expect(served).toEqual(["a", "first"]);
  });

  it("keeps one account's reads to its share while others are served, and never holds back its transaction", async () => {
    const { served, ask, done } = lineOf(6, 2);
    for (let i = 0; i < 6; i++) void ask("a");
    void ask("b");
    void ask("a", false);
    await settle();
    expect(served).toEqual(["a", "a", "b", "a"]);
    await done();
    expect(served).toEqual(["a", "a", "b", "a", "a"]);
  });

  it("lets a caller that waited too long leave, and its turn goes to the next", async () => {
    const { line, served, ask, done } = lineOf(1, 1);
    void ask("a");
    const late = ask("b", true, 20);
    void ask("c");
    await expect(late).rejects.toBeInstanceOf(DatabaseBusyError);
    expect(line.waiting()).toBe(1);
    await done();
    expect([served, line.waiting()]).toEqual([["a", "c"], 0]);
  });

  it("answers a small read at once while another account's heavy ones fill what they may", async () => {
    let busy = 0;
    const slow: Array<() => void> = [];
    const connection = () => ({
      query: (sql: unknown) => (sql === "slow" ? new Promise((resolve) => slow.push(() => resolve(undefined))) : Promise.resolve(sql)),
      execute: () => Promise.resolve(), release: () => void busy--,
    });
    const pool = { getConnection: async () => (busy++, connection()), query: async () => undefined, execute: async () => undefined } as never as Parameters<typeof limitPool>[0];
    limitPool(pool, { connections: 4, readsPerAccount: 2, writers: 3, waitMs: 0, statementMs: 0 });
    const heavy = askingFor({ type: "local", id: 1 }, () => Promise.all(Array.from({ length: 20 }, () => pool.query("slow"))));
    await settle();
    expect(busy).toBe(2);
    await expect(askingFor({ type: "local", id: 2 }, () => pool.query("small"))).resolves.toBe("small");
    await expect(askingFirst(() => pool.query("who"))).resolves.toBe("who");
    while (slow.length) {
      slow.splice(0).forEach((finish) => finish());
      await settle();
    }
    await heavy;
    expect(busy).toBe(0);
  });
});
