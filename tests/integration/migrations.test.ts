import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appliedVersions, currentVersion, migrate, targetVersion } from "@/lib/migrate";
import { MIGRATIONS } from "@/lib/migrations/index";
import { migration001 } from "@/lib/migrations/001-initial";

/**
 * The upgrade path is the highest-risk change in the 2.0 release: an existing
 * installation has captured data that must survive being pulled into a tenancy
 * model that did not exist when it was written. These tests build a genuine 1.0
 * database, populate it, and assert nothing is lost.
 */

let dir: string;
let db: Database.Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hookwell-migrate-"));
  db = new Database(join(dir, "test.db"));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Build a database exactly as Hookwell 1.0 would have left it. */
function buildLegacyDatabase(endpointCount = 3, requestsEach = 4) {
  migration001.up(db);

  const insertEndpoint = db.prepare(
    "INSERT INTO endpoints (id, name, slug, forward_url, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const insertRequest = db.prepare(
    `INSERT INTO requests (id, endpoint_id, method, path, query, headers_json, body,
                           body_encoding, body_truncated, content_type, size_bytes, ip, received_at)
     VALUES (?, ?, 'POST', ?, '', '[["content-type","application/json"]]', ?, 'utf8', 0,
             'application/json', ?, '203.0.113.9', ?)`,
  );

  for (let e = 0; e < endpointCount; e += 1) {
    const endpointId = `ep_legacy${e}`;
    insertEndpoint.run(
      endpointId,
      `Legacy endpoint ${e}`,
      `legacy-slug-${e}`,
      e === 0 ? "http://127.0.0.1:9999/hook" : null,
      "2026-01-01T00:00:00.000Z",
    );

    for (let r = 0; r < requestsEach; r += 1) {
      const body = JSON.stringify({ endpoint: e, seq: r });
      insertRequest.run(
        `rq_legacy${e}_${r}`,
        endpointId,
        `/h/legacy-slug-${e}`,
        body,
        body.length,
        `2026-01-0${r + 1}T00:00:00.000Z`,
      );
    }
  }

  // 1.0 recorded its version here, before the migration runner existed.
  db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '1')").run();
}

describe("migration runner", () => {
  it("applies every migration to an empty database", () => {
    const applied = migrate(db);
    expect(applied).toEqual([1, 2]);
    expect(currentVersion(db)).toBe(targetVersion());
  });

  it("is idempotent — a second run does nothing", () => {
    migrate(db);
    expect(migrate(db)).toEqual([]);
    expect(currentVersion(db)).toBe(targetVersion());
  });

  it("records what it applied and when", () => {
    migrate(db);
    const rows = db
      .prepare("SELECT version, name, applied_at FROM migrations ORDER BY version")
      .all() as { version: number; name: string; applied_at: string }[];

    expect(rows.map((row) => row.version)).toEqual([1, 2]);
    expect(rows[0]?.name).toBe("initial-schema");
    expect(rows[1]?.name).toBe("multi-tenancy");
    expect(Number.isNaN(Date.parse(rows[0]!.applied_at))).toBe(false);
  });

  it("adopts a 1.0 schema instead of re-running the initial migration", () => {
    buildLegacyDatabase(1, 1);

    // Only 002 should run: 001 is recognised as already present.
    expect(migrate(db)).toEqual([2]);

    const initial = db.prepare("SELECT name FROM migrations WHERE version = 1").get() as {
      name: string;
    };
    expect(initial.name).toContain("adopted");
  });

  it("applies only the migrations that are missing", () => {
    migration001.up(db);
    db.exec(
      "CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    db.prepare("INSERT INTO migrations VALUES (1, 'initial-schema', ?)").run(
      new Date().toISOString(),
    );

    expect(migrate(db)).toEqual([2]);
  });

  it("rolls back a failing migration and leaves the database untouched", () => {
    migrate(db);
    const before = db.prepare("SELECT COUNT(*) AS n FROM organizations").get() as { n: number };

    const broken = {
      version: 999,
      name: "deliberately-broken",
      up(database: Database.Database) {
        database.exec(
          "INSERT INTO organizations (id, name, slug, created_at) VALUES ('org_x','X','x','now')",
        );
        database.exec("THIS IS NOT VALID SQL");
      },
    };

    expect(() => migrate(db, [...MIGRATIONS, broken])).toThrow(/Migration 999/);

    // The partial insert must not have survived.
    const after = db.prepare("SELECT COUNT(*) AS n FROM organizations").get() as { n: number };
    expect(after.n).toBe(before.n);
    expect(appliedVersions(db).has(999)).toBe(false);
  });

  it("leaves no foreign key violations behind", () => {
    migrate(db);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });
});

describe("upgrading a Hookwell 1.0 installation", () => {
  it("adopts existing endpoints into a real project without losing requests", () => {
    buildLegacyDatabase(3, 4);

    const requestsBefore = (db.prepare("SELECT COUNT(*) AS n FROM requests").get() as { n: number })
      .n;
    expect(requestsBefore).toBe(12);

    expect(migrate(db)).toEqual([2]);

    // Every request survived.
    const requestsAfter = (db.prepare("SELECT COUNT(*) AS n FROM requests").get() as { n: number })
      .n;
    expect(requestsAfter).toBe(12);

    // Every endpoint survived and now belongs to a project.
    const endpoints = db
      .prepare("SELECT id, slug, forward_url, project_id FROM endpoints ORDER BY id")
      .all() as { id: string; slug: string; forward_url: string | null; project_id: string }[];

    expect(endpoints).toHaveLength(3);
    expect(endpoints.every((endpoint) => endpoint.project_id !== null)).toBe(true);
    expect(new Set(endpoints.map((endpoint) => endpoint.project_id)).size).toBe(1);

    // Slugs are the capture URLs people have already configured in Stripe and
    // elsewhere. If these changed, the upgrade would silently break production.
    expect(endpoints.map((endpoint) => endpoint.slug)).toEqual([
      "legacy-slug-0",
      "legacy-slug-1",
      "legacy-slug-2",
    ]);

    // Settings survived too.
    expect(endpoints[0]?.forward_url).toBe("http://127.0.0.1:9999/hook");
  });

  it("creates an owner, organisation, and project for the adopted data", () => {
    buildLegacyDatabase(1, 1);
    migrate(db);

    const user = db.prepare("SELECT * FROM users").get() as {
      id: string;
      email: string;
      is_bootstrap: number;
      password_hash: string | null;
    };
    expect(user.is_bootstrap).toBe(1);
    expect(user.email).toBe("admin@localhost");
    // No password until one is set — the legacy token is the way in.
    expect(user.password_hash).toBeNull();

    const membership = db.prepare("SELECT role, org_id, user_id FROM memberships").get() as {
      role: string;
      org_id: string;
      user_id: string;
    };
    expect(membership.role).toBe("owner");
    expect(membership.user_id).toBe(user.id);

    const project = db.prepare("SELECT id, org_id, name FROM projects").get() as {
      id: string;
      org_id: string;
      name: string;
    };
    expect(project.org_id).toBe(membership.org_id);
    expect(project.name).toBe("Default");
  });

  it("keeps request bodies byte-identical through the upgrade", () => {
    buildLegacyDatabase(1, 3);
    const before = db
      .prepare("SELECT id, body, headers_json, received_at FROM requests ORDER BY id")
      .all();

    migrate(db);

    const after = db
      .prepare("SELECT id, body, headers_json, received_at FROM requests ORDER BY id")
      .all();
    expect(after).toEqual(before);
  });

  it("does not invent an account for a database that has no endpoints", () => {
    // A fresh install should start empty and let a real person sign up.
    migrate(db);
    const users = db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number };
    const orgs = db.prepare("SELECT COUNT(*) AS n FROM organizations").get() as { n: number };
    expect(users.n).toBe(0);
    expect(orgs.n).toBe(0);
  });

  it("enforces the new ownership constraint after the rebuild", () => {
    buildLegacyDatabase(1, 1);
    migrate(db);

    expect(() =>
      db
        .prepare(
          "INSERT INTO endpoints (id, project_id, name, slug, created_at) VALUES ('ep_x', NULL, 'x', 'x-slug', 'now')",
        )
        .run(),
    ).toThrow(/NOT NULL/);

    expect(() =>
      db
        .prepare(
          "INSERT INTO endpoints (id, project_id, name, slug, created_at) VALUES ('ep_y', 'prj_nope', 'y', 'y-slug', 'now')",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it("cascades a deleted project through its endpoints to their requests", () => {
    buildLegacyDatabase(2, 3);
    migrate(db);

    const project = db.prepare("SELECT id FROM projects").get() as { id: string };
    db.prepare("DELETE FROM projects WHERE id = ?").run(project.id);

    expect((db.prepare("SELECT COUNT(*) AS n FROM endpoints").get() as { n: number }).n).toBe(0);
    expect((db.prepare("SELECT COUNT(*) AS n FROM requests").get() as { n: number }).n).toBe(0);
  });
});
