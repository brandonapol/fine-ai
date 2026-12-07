import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { err, ok, type Result } from "../result.js";
import * as schema from "./schema.js";

export type Db = BetterSQLite3Database<typeof schema>;

const migrationsFolder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "drizzle");

export const openDb = (path: string): Result<Db, string> => {
  try {
    const sqlite = new Database(path);
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");
    sqlite.pragma("busy_timeout = 5000");
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder });
    return ok(db);
  } catch (cause) {
    return err(cause instanceof Error ? cause.message : String(cause));
  }
};

export const openMemoryDb = (): Result<Db, string> => openDb(":memory:");

export const closeDb = (db: Db): void => {
  (db as unknown as { $client: { close: () => void } }).$client.close();
};
