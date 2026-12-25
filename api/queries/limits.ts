/**
 * A limit on waiting for the database, so a database that stops answering gives people an answer instead of a spinner.
 *
 * MySQL does not refuse a write it cannot store (a full disk, a lock nobody lets go of): it holds it and keeps the
 * connection. Without a limit every connection of the pool ends up held and every screen hangs behind them. Here a
 * statement is given up on after `statementMs` and a caller waits `waitMs` for a connection, and only `writers` of the
 * pool's connections may be busy writing, so reads go on while writes are stuck. A connection given up on goes back to
 * the pool when the database at last finishes with it, and an open transaction is rolled back then.
 *
 * When every connection is taken, the wait is shared: finding out whose request it is goes first, then each account has
 * its turn in order, however many statements it has waiting, and one account's reads hold at most `readsPerAccount`
 * connections at once. So one person's long history, or an app that asks for everything, does not hold up everybody.
 *
 * Giving up does not cancel: a write of one statement, or a COMMIT, that the database holds still happens when it can.
 * So a change that ends in this error is told to the person as "check before trying again", never as "not saved".
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** Nobody answered in time: no connection came free, or a statement did not end. */
export class DatabaseBusyError extends Error {
  readonly code = "DB_BUSY";

  constructor(readonly waitedFor: "connection" | "statement") {
    super(`The database did not answer in time (waiting for a ${waitedFor})`);
    this.name = "DatabaseBusyError";
  }
}

/** Whether this error, or one it was wrapped in, is the limit above. */
export function isDatabaseBusy(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; current && depth < 6; depth++) {
    if (current instanceof DatabaseBusyError) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** Whose statements these are: an account's key, or `first` for the short reads every request begins with. */
type Asker = { first: true } | { account: string };
const askers = new AsyncLocalStorage<Asker>();

/** Runs `work` with its statements counted as this account's. */
export const askingFor = <T>(account: { type: string; id: number | string }, work: () => T): T => askers.run({ account: `${account.type}:${account.id}` }, work);
/** Runs `work` ahead of everybody waiting for a connection: for finding out whose request it is, and nothing longer. */
export const askingFirst = <T>(work: () => T): T => askers.run({ first: true }, work);

export interface PoolLimits {
  /** Connections in the pool: who gets the next free one is decided here, not by the pool. */
  connections: number;
  /** Connections one account's reads may hold at once. A transaction is not counted: it may need a read to finish. */
  readsPerAccount: number;
  /** Connections that may be busy writing at once; the rest stay for reads. */
  writers: number;
  /** Longest wait for a connection, 0 for no limit. */
  waitMs: number;
  /** Longest wait for one statement, 0 for no limit. */
  statementMs: number;
}

type Call = (...args: unknown[]) => Promise<unknown>;

/** A checked-out connection, as far as this file touches it. */
interface Checkout {
  query: Call;
  execute: Call;
  beginTransaction?: Call;
  commit?: Call;
  rollback?: Call;
  release: () => void;
  destroy?: () => void;
}

interface LimitedPool {
  getConnection: () => Promise<Checkout>;
  query: Call;
  execute: Call;
}

const STATEMENTS = ["query", "execute", "beginTransaction", "commit", "rollback"] as const;

const noop = () => {};

function within<T>(promise: Promise<T>, ms: number, waitedFor: DatabaseBusyError["waitedFor"]): Promise<T> {
  if (!ms) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new DatabaseBusyError(waitedFor)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

type GiveBack = () => void;

type Account = string | symbol;

interface Waiting {
  account: Account;
  counted: boolean;
  start: () => void;
}

/**
 * `size` turns. A free one goes to the first of the `first` line, else to the next account in a circle; an account that
 * already holds `perAccount` counted turns waits for one of its own. A statement of no known account (somebody
 * signing in, a job, a route outside the app's procedures) stands in the circle by itself.
 */
export function fairTurns(size: number, perAccount: number) {
  let free = size;
  const first: Waiting[] = [];
  /** Accounts with somebody waiting, the next to be served at the front. */
  const lines = new Map<Account, Waiting[]>();
  const held = new Map<Account, number>();
  const mayStart = (one: Waiting) => !one.counted || (held.get(one.account) ?? 0) < perAccount;

  const next = (): Waiting | undefined => {
    if (first.length) return first.shift();
    for (const [account, line] of lines) {
      const index = line.findIndex(mayStart);
      if (index < 0) continue;
      const [one] = line.splice(index, 1);
      // To the back of the circle, or out of it.
      lines.delete(account);
      if (line.length) lines.set(account, line);
      return one;
    }
    return undefined;
  };
  const serve = () => {
    while (free > 0) {
      const one = next();
      if (!one) return;
      free--;
      if (one.counted) held.set(one.account, (held.get(one.account) ?? 0) + 1);
      one.start();
    }
  };
  const leave = (one: Waiting) => {
    const line = first.includes(one) ? first : lines.get(one.account);
    if (!line) return;
    line.splice(line.indexOf(one), 1);
    if (!line.length) lines.delete(one.account);
  };

  return {
    waiting: () => first.length + [...lines.values()].reduce((sum, line) => sum + line.length, 0),
    /** `counted`: held against the account's own share. */
    take: (waitMs: number, asker: Asker | undefined, counted: boolean): Promise<GiveBack> =>
      new Promise((resolve, reject) => {
        const ahead = asker !== undefined && "first" in asker;
        const account: Account = asker && "account" in asker ? asker.account : Symbol("no account");
        let timer: NodeJS.Timeout | undefined;
        const one: Waiting = {
          account,
          counted: counted && typeof account === "string",
          start: () => {
            clearTimeout(timer);
            resolve(() => {
              free++;
              if (one.counted) {
                const left = (held.get(account) ?? 1) - 1;
                if (left) held.set(account, left);
                else held.delete(account);
              }
              serve();
            });
          },
        };
        if (ahead) first.push(one);
        else lines.set(account, [...(lines.get(account) ?? []), one]);
        serve();
        if (waitMs && (first.includes(one) || lines.get(account)?.includes(one))) {
          timer = setTimeout(() => {
            leave(one);
            reject(new DatabaseBusyError("connection"));
          }, waitMs);
          timer.unref?.();
        }
      }),
  };
}

const WRITE = /^\s*(insert|update|delete|replace)\b/i;

/** Replaces the pool's `query`, `execute` and `getConnection` with ones that keep to `limits`. Returns how many wait. */
export function limitPool(pool: LimitedPool, limits: PoolLimits): { waiting: () => number } {
  const rawGetConnection = pool.getConnection.bind(pool);
  const writers = fairTurns(limits.writers, limits.writers);
  const line = fairTurns(limits.connections, limits.readsPerAccount);

  async function connect(writes: boolean): Promise<Checkout> {
    const started = Date.now();
    const left = () => (limits.waitMs ? Math.max(1, limits.waitMs - (Date.now() - started)) : 0);
    const endWriterTurn = writes ? await writers.take(limits.waitMs, askers.getStore(), false) : noop;
    const endOwnTurn = await line.take(left(), askers.getStore(), !writes).catch((error) => {
      endWriterTurn();
      throw error;
    });
    const endTurn = () => {
      endOwnTurn();
      endWriterTurn();
    };
    const pending = rawGetConnection();
    let connection: Checkout;
    try {
      connection = await within(pending, left(), "connection");
    } catch (error) {
      // The pool hands the connection over later anyway: it goes straight back.
      pending.then((late) => late.release(), noop);
      endTurn();
      throw error;
    }
    return guard(connection, endTurn);
  }

  /** One checkout: its statements are limited, and it is returned only when the database is done with it. */
  function guard(connection: Checkout, endTurn: () => void): Checkout {
    let stuck: Promise<unknown> | null = null;
    let returned = false;
    const release = connection.release.bind(connection);
    const run = connection.query.bind(connection);

    for (const name of STATEMENTS) {
      const raw = connection[name]?.bind(connection);
      if (!raw) continue;
      connection[name] = (...args: unknown[]) => {
        // Anything sent after a statement that was given up on would queue behind it.
        if (stuck) return Promise.reject(new DatabaseBusyError("statement"));
        const statement = raw(...args);
        return within(statement, limits.statementMs, "statement").catch((error) => {
          if (error instanceof DatabaseBusyError) stuck = statement;
          throw error;
        });
      };
    }

    connection.release = () => {
      if (returned) return;
      returned = true;
      const giveBack = () => {
        release();
        endTurn();
      };
      if (!stuck) return giveBack();
      void stuck
        .then(noop, noop)
        .then(() => run("ROLLBACK"))
        .then(noop, noop)
        .then(giveBack);
    };
    const destroy = connection.destroy?.bind(connection);
    if (destroy) {
      connection.destroy = () => {
        if (returned) return;
        returned = true;
        destroy();
        endTurn();
      };
    }
    return connection;
  }

  const once =
    (method: "query" | "execute"): Call =>
    async (...args) => {
      const sql = typeof args[0] === "string" ? args[0] : ((args[0] as { sql?: string } | undefined)?.sql ?? "");
      const connection = await connect(WRITE.test(sql));
      try {
        return await connection[method](...args);
      } finally {
        connection.release();
      }
    };

  pool.query = once("query");
  pool.execute = once("execute");
  // A connection asked for by name is a transaction, or a job that writes.
  pool.getConnection = () => connect(true);
  return { waiting: () => line.waiting() + writers.waiting() };
}
