import type {
  DatabaseSync,
  StatementResultingChanges,
  StatementSync,
} from "node:sqlite";

import { BetterSQLiteSession } from "drizzle-orm/better-sqlite3/session";
import { BaseSQLiteDatabase, SQLiteSyncDialect } from "drizzle-orm/sqlite-core";

export type DrizzleDatabase = BaseSQLiteDatabase<
  "sync",
  StatementResultingChanges
>;

const MAX_CACHED_STATEMENTS = 256;

type CachedStatement = StatementSync & { raw: () => StatementSync };

function getCachedStatement(
  cache: Map<string, StatementSync>,
  database: DatabaseSync,
  sql: string,
  raw: boolean
): StatementSync {
  const cached = cache.get(sql);
  if (cached) {
    return cached;
  }

  if (cache.size >= MAX_CACHED_STATEMENTS) {
    cache.clear();
  }

  const statement = database.prepare(sql);
  if (raw) {
    statement.setReturnArrays(true);
  }
  cache.set(sql, statement);
  return statement;
}

/** Nests as a savepoint, because SQLite cannot nest transactions. */
function runInTransaction<A>(database: DatabaseSync, execute: () => A): A {
  const [begin, commit, rollback] = database.isTransaction
    ? [
        "savepoint nested",
        "release nested",
        "rollback to nested; release nested",
      ]
    : ["begin", "commit", "rollback"];

  database.exec(begin);
  try {
    const result = execute();
    database.exec(commit);
    return result;
  } catch (error) {
    // SQLite rolls back by itself after some errors, such as a full disk.
    if (database.isTransaction) {
      database.exec(rollback);
    }
    throw error;
  }
}

/**
 * Runs Drizzle's better-sqlite3 session on Node's built-in SQLite. Replace it
 * with `drizzle-orm/node-sqlite` once Drizzle 1.0 is stable.
 */
export function createDrizzle(database: DatabaseSync): DrizzleDatabase {
  const statements = new Map<string, CachedStatement>();
  const rawStatements = new Map<string, StatementSync>();

  const client = {
    prepare: (sql: string): CachedStatement => {
      const cached = statements.get(sql);
      if (cached) {
        return cached;
      }

      if (statements.size >= MAX_CACHED_STATEMENTS) {
        statements.clear();
      }

      const statement = Object.assign(database.prepare(sql), {
        raw: () => getCachedStatement(rawStatements, database, sql, true),
      });
      statements.set(sql, statement);
      return statement;
    },
    transaction: <T, A>(execute: (transaction: T) => A) => ({
      deferred: (transaction: T) =>
        runInTransaction(database, () => execute(transaction)),
    }),
  };
  const dialect = new SQLiteSyncDialect();
  const session = new BetterSQLiteSession(
    client as unknown as ConstructorParameters<typeof BetterSQLiteSession>[0],
    dialect,
    undefined
  );

  return new BaseSQLiteDatabase(
    "sync",
    dialect,
    session,
    undefined
  ) as DrizzleDatabase;
}
