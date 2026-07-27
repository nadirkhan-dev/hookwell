import type { Database } from "better-sqlite3";
import { log } from "./log";
import { MIGRATIONS } from "./migrations/index";

/**
 * Migration runner.
 *
 * Version 1.0 created its schema with `CREATE TABLE IF NOT EXISTS`, which is fine
 * for creating tables and useless for changing them. This runner applies ordered,
 * transactional migrations and records what it has done, so an existing
 * installation can be upgraded in place without losing captured data.
 *
 * Rules:
 *   - Migrations are append-only. Never edit one that has shipped; add another.
 *   - Each runs inside a transaction: it either applies completely or not at all.
 *   - There is no down path. A downgrade is a restore from backup, which the
 *     deployment guide already instructs operators to take.
 */

export interface Migration {
  readonly version: number;
  readonly name: string;
  /** Applies the change. Runs inside a transaction. */
  up(db: Database): void;
}

const RUNNER_SCHEMA = `
CREATE TABLE IF NOT EXISTS migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
`;

/**
 * Recognise a database created by Hookwell 1.0 and record migration 1 as already
 * applied.
 *
 * A 1.0 database has the initial tables and `schema_meta.version = '1'`, but no
 * `migrations` table — the runner did not exist yet. Migration 001 is written to
 * be idempotent, so re-running it would be harmless; adopting it explicitly is
 * better, because it states the intent instead of depending on that property, and
 * the migration log then honestly reflects the database's history.
 */
function adoptLegacySchema(db: Database): void {
  const alreadyRecorded = db.prepare("SELECT COUNT(*) AS n FROM migrations").get() as { n: number };
  if (alreadyRecorded.n > 0) return;

  const hasEndpoints = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'endpoints'")
    .get();
  if (!hasEndpoints) return;

  db.prepare("INSERT INTO migrations (version, name, applied_at) VALUES (1, ?, ?)").run(
    "initial-schema (adopted from a 1.0 database)",
    new Date().toISOString(),
  );

  log.info("adopted an existing 1.0 schema", { version: 1 });
}

export function appliedVersions(db: Database): Set<number> {
  db.exec(RUNNER_SCHEMA);
  adoptLegacySchema(db);
  const rows = db.prepare("SELECT version FROM migrations").all() as { version: number }[];
  return new Set(rows.map((row) => row.version));
}

/**
 * Apply every migration that has not run yet, in version order.
 * Returns the versions applied during this call.
 */
export function migrate(db: Database, migrations: readonly Migration[] = MIGRATIONS): number[] {
  const applied = appliedVersions(db);
  const pending = [...migrations]
    .sort((a, b) => a.version - b.version)
    .filter((migration) => !applied.has(migration.version));

  if (pending.length === 0) return [];

  const record = db.prepare("INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)");

  const done: number[] = [];

  for (const migration of pending) {
    const started = Date.now();

    // Foreign keys are disabled for the duration of a migration: SQLite's
    // table-rebuild idiom (create new, copy, drop old, rename) would otherwise
    // trip constraints halfway through. This must happen outside the
    // transaction — SQLite ignores the pragma while one is open.
    const foreignKeysWereOn = db.pragma("foreign_keys", { simple: true }) === 1;
    if (foreignKeysWereOn) db.pragma("foreign_keys = OFF");

    try {
      db.transaction(() => {
        migration.up(db);
        record.run(migration.version, migration.name, new Date().toISOString());
      })();
    } catch (error) {
      log.error("migration failed", {
        version: migration.version,
        name: migration.name,
        error: error instanceof Error ? error.message : "unknown error",
      });
      throw new Error(
        `Migration ${migration.version} (${migration.name}) failed and was rolled back. ` +
          `The database is unchanged. Original error: ${
            error instanceof Error ? error.message : String(error)
          }`,
      );
    } finally {
      if (foreignKeysWereOn) db.pragma("foreign_keys = ON");
    }

    // A rebuild that broke a reference should surface now, not at the next write.
    const violations = db.pragma("foreign_key_check") as unknown[];
    if (violations.length > 0) {
      throw new Error(
        `Migration ${migration.version} (${migration.name}) left ${violations.length} ` +
          `foreign key violation(s). Restore from backup before continuing.`,
      );
    }

    done.push(migration.version);
    log.info("migration applied", {
      version: migration.version,
      name: migration.name,
      ms: Date.now() - started,
    });
  }

  return done;
}

/** Highest migration version known to this build. */
export function targetVersion(migrations: readonly Migration[] = MIGRATIONS): number {
  return migrations.reduce((max, migration) => Math.max(max, migration.version), 0);
}

/** Highest migration version actually present in the database. */
export function currentVersion(db: Database): number {
  db.exec(RUNNER_SCHEMA);
  adoptLegacySchema(db);
  const row = db.prepare("SELECT MAX(version) AS version FROM migrations").get() as {
    version: number | null;
  };
  return row.version ?? 0;
}
