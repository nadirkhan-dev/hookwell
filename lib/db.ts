import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { env } from "./env";
import { log } from "./log";
import { currentVersion, migrate, targetVersion } from "./migrate";

/**
 * Embedded SQLite datastore (docs/DECISIONS.md D2).
 *
 * better-sqlite3 is synchronous and in-process: point queries cost single-digit
 * microseconds, there is no connection pool to exhaust, and the capture hot path
 * has no await points between INSERT and prune — so no interleaving hazards.
 */

/** Schema version this build expects. Raised by adding a migration. */
export const SCHEMA_VERSION = targetVersion();

export type Db = Database.Database;

function createConnection(): Db {
  const path = resolve(env.HOOKWELL_DB_PATH);
  mkdirSync(dirname(path), { recursive: true });

  const db = new Database(path);

  // WAL keeps readers non-blocking while a capture writes; busy_timeout stops
  // concurrent writers from failing outright under burst load.
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  // Schema changes are applied before anything reads the database, so a route
  // handler can never observe a half-upgraded store.
  const before = currentVersion(db);
  const applied = migrate(db);

  if (applied.length > 0) {
    log.info("database migrated", {
      path,
      from: before,
      to: currentVersion(db),
      applied: applied.join(","),
    });
  }

  db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', ?)").run(
    String(currentVersion(db)),
  );

  log.info("database ready", { path, schemaVersion: currentVersion(db) });
  return db;
}

/**
 * A `globalThis` singleton so that Next.js dev-mode hot reloads and separately
 * evaluated route-handler module graphs share one connection (and therefore one
 * WAL writer) instead of accumulating file handles.
 */
const globalRef = globalThis as typeof globalThis & { __hookwellDb?: Db };

export function getDb(): Db {
  if (!globalRef.__hookwellDb) {
    globalRef.__hookwellDb = createConnection();
  }
  return globalRef.__hookwellDb;
}

/** Test helper: drop the cached connection so a fresh file can be opened. */
export function closeDb(): void {
  if (globalRef.__hookwellDb) {
    globalRef.__hookwellDb.close();
    globalRef.__hookwellDb = undefined;
  }
}
