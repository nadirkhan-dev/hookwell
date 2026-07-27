import type { Migration } from "../migrate";

/**
 * The 1.0 schema.
 *
 * Every statement is `IF NOT EXISTS` because this migration must be a no-op on a
 * database created by Hookwell 1.0, which built these tables before the migration
 * runner existed. Recording version 1 lets such an installation continue from
 * migration 002 without re-creating anything.
 */
export const migration001: Migration = {
  version: 1,
  name: "initial-schema",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS endpoints (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
        slug        TEXT NOT NULL UNIQUE,
        forward_url TEXT,
        created_at  TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS requests (
        id                  TEXT PRIMARY KEY,
        endpoint_id         TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
        method              TEXT NOT NULL,
        path                TEXT NOT NULL,
        query               TEXT NOT NULL DEFAULT '',
        headers_json        TEXT NOT NULL,
        body                TEXT NOT NULL DEFAULT '',
        body_encoding       TEXT NOT NULL DEFAULT 'utf8'
                              CHECK(body_encoding IN ('utf8','base64')),
        body_truncated      INTEGER NOT NULL DEFAULT 0,
        content_type        TEXT,
        size_bytes          INTEGER NOT NULL DEFAULT 0,
        ip                  TEXT,
        received_at         TEXT NOT NULL,
        forward_status      INTEGER,
        forward_error       TEXT,
        forward_duration_ms INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_requests_endpoint_time
        ON requests(endpoint_id, received_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_endpoints_slug ON endpoints(slug);
    `);
  },
};
