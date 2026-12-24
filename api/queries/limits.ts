/**
 * A limit on waiting for the database, so a database that stops answering gives people an answer instead of a spinner.
 *
 * MySQL does not refuse a write it cannot store (a full disk, a lock nobody lets go of): it holds it and keeps the
 * connection. Without a limit every connection of the pool ends up held and every screen hangs behind them. Here a
 * statement is given up on after `statementMs` and a caller waits `waitMs` for a connection, and only `writers` of the
 * pool's connections may be busy writing, so reads go on while writes are stuck. A connection given up on goes back to
 * the pool when the database at last finishes with it, and an open transaction is rolled back then.
 *
 * Giving up does not cancel: a write of one statement, or a COMMIT, that the database holds still happens when it can.
 * So a change that ends in this error is told to the person as "check before trying again", never as "not saved".
 */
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

export interface PoolLimits {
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

/** `size` turns, handed out in order; a caller that waits longer than `waitMs` leaves the line. */
function turns(size: number) {
  let free = size;
  const line: Array<() => void> = [];
  const giveBack = () => {
    const next = line.shift();
    if (next) next();
    else free++;
  };
  return (waitMs: number): Promise<() => void> => {
    if (free > 0) {
      free--;
      return Promise.resolve(giveBack);
    }
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const mine = () => {
        clearTimeout(timer);
        resolve(giveBack);
      };
      line.push(mine);
      if (waitMs) {
        timer = setTimeout(() => {
          line.splice(line.indexOf(mine), 1);
          reject(new DatabaseBusyError("connection"));
        }, waitMs);
        timer.unref?.();
      }
    });
  };
}

const WRITE = /^\s*(insert|update|delete|replace)\b/i;

/** Replaces the pool's `query`, `execute` and `getConnection` with ones that keep to `limits`. */
export function limitPool(pool: LimitedPool, limits: PoolLimits): void {
  const rawGetConnection = pool.getConnection.bind(pool);
  const takeWriterTurn = turns(limits.writers);

  async function connect(writes: boolean): Promise<Checkout> {
    const started = Date.now();
    const endTurn = writes ? await takeWriterTurn(limits.waitMs) : noop;
    const pending = rawGetConnection();
    let connection: Checkout;
    try {
      const left = limits.waitMs ? Math.max(1, limits.waitMs - (Date.now() - started)) : 0;
      connection = await within(pending, left, "connection");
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
}
