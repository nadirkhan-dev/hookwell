import type { Migration } from "../migrate";

/**
 * Multi-tenancy: users, organisations, projects, API keys, alerts.
 *
 * The important half of this migration is not the new tables — it is the backfill
 * at the bottom. An existing 1.0 installation has endpoints that belong to nobody,
 * and every one of them has to end up inside a real project owned by a real
 * account, or upgrading would orphan the operator's captured history.
 */
export const migration002: Migration = {
  version: 2,
  name: "multi-tenancy",
  up(db) {
    db.exec(`
      /* ── Identity ──────────────────────────────────────────────────────── */

      CREATE TABLE users (
        id            TEXT PRIMARY KEY,
        email         TEXT NOT NULL,
        email_lower   TEXT NOT NULL UNIQUE,   -- explicit rather than COLLATE, so
                                              -- lookups are index-friendly and the
                                              -- original casing is preserved
        name          TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
        password_hash TEXT,                   -- null until a bootstrap owner sets one
        is_active     INTEGER NOT NULL DEFAULT 1,
        is_bootstrap  INTEGER NOT NULL DEFAULT 0,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL,
        last_login_at TEXT
      );

      CREATE TABLE password_resets (
        id         TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,      -- only the hash is stored
        expires_at TEXT NOT NULL,
        used_at    TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX idx_password_resets_user ON password_resets(user_id);

      /* ── Tenancy ───────────────────────────────────────────────────────── */

      CREATE TABLE organizations (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
        slug       TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE memberships (
        id         TEXT PRIMARY KEY,
        org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role       TEXT NOT NULL CHECK(role IN ('owner','admin','developer','viewer')),
        created_at TEXT NOT NULL,
        UNIQUE(org_id, user_id)
      );

      CREATE INDEX idx_memberships_user ON memberships(user_id);

      CREATE TABLE invitations (
        id         TEXT PRIMARY KEY,
        org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        email      TEXT NOT NULL,
        role       TEXT NOT NULL CHECK(role IN ('owner','admin','developer','viewer')),
        token_hash TEXT NOT NULL UNIQUE,
        invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        expires_at TEXT NOT NULL,
        accepted_at TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX idx_invitations_org ON invitations(org_id);

      CREATE TABLE projects (
        id         TEXT PRIMARY KEY,
        org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        name       TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
        slug       TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(org_id, slug)
      );

      CREATE INDEX idx_projects_org ON projects(org_id);

      /* Per-project role override. Absent means "use the organisation role". */
      CREATE TABLE project_members (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role       TEXT NOT NULL CHECK(role IN ('owner','admin','developer','viewer')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, user_id)
      );

      /* ── API keys ──────────────────────────────────────────────────────── */

      CREATE TABLE api_keys (
        id           TEXT PRIMARY KEY,
        org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        project_id   TEXT REFERENCES projects(id) ON DELETE CASCADE, -- null = org-wide
        name         TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
        prefix       TEXT NOT NULL UNIQUE,   -- the public half, safe to display
        key_hash     TEXT NOT NULL,          -- SHA-256 of the whole key
        scopes_json  TEXT NOT NULL,
        created_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at   TEXT NOT NULL,
        expires_at   TEXT,
        last_used_at TEXT,
        revoked_at   TEXT,
        rotated_from TEXT REFERENCES api_keys(id) ON DELETE SET NULL
      );

      CREATE INDEX idx_api_keys_org ON api_keys(org_id);
      CREATE INDEX idx_api_keys_prefix ON api_keys(prefix);

      /* ── Notifications and alerts ──────────────────────────────────────── */

      CREATE TABLE notification_channels (
        id          TEXT PRIMARY KEY,
        org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        project_id  TEXT REFERENCES projects(id) ON DELETE CASCADE,
        type        TEXT NOT NULL CHECK(type IN ('slack','email')),
        name        TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
        config_json TEXT NOT NULL,           -- {webhookUrl} | {to}
        is_active   INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL
      );

      CREATE INDEX idx_channels_project ON notification_channels(project_id);

      CREATE TABLE alert_rules (
        id               TEXT PRIMARY KEY,
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        endpoint_id      TEXT REFERENCES endpoints(id) ON DELETE CASCADE, -- null = all
        type             TEXT NOT NULL CHECK(type IN
                           ('delivery_failure','error_rate','endpoint_down','security')),
        threshold        REAL NOT NULL DEFAULT 0,
        window_minutes   INTEGER NOT NULL DEFAULT 15,
        min_sample       INTEGER NOT NULL DEFAULT 5,
        cooldown_minutes INTEGER NOT NULL DEFAULT 30,
        channel_ids_json TEXT NOT NULL DEFAULT '[]',
        is_active        INTEGER NOT NULL DEFAULT 1,
        last_fired_at    TEXT,
        created_at       TEXT NOT NULL
      );

      CREATE INDEX idx_alert_rules_project ON alert_rules(project_id, is_active);

      CREATE TABLE alert_events (
        id            TEXT PRIMARY KEY,
        rule_id       TEXT REFERENCES alert_rules(id) ON DELETE SET NULL,
        project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        endpoint_id   TEXT REFERENCES endpoints(id) ON DELETE SET NULL,
        type          TEXT NOT NULL,
        severity      TEXT NOT NULL CHECK(severity IN ('info','warning','critical')),
        title         TEXT NOT NULL,
        detail_json   TEXT NOT NULL DEFAULT '{}',
        delivery_json TEXT NOT NULL DEFAULT '[]',
        created_at    TEXT NOT NULL
      );

      CREATE INDEX idx_alert_events_project ON alert_events(project_id, created_at DESC);

      /* ── Security audit trail ──────────────────────────────────────────── */

      CREATE TABLE security_events (
        id          TEXT PRIMARY KEY,
        org_id      TEXT REFERENCES organizations(id) ON DELETE CASCADE,
        user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
        type        TEXT NOT NULL,
        severity    TEXT NOT NULL CHECK(severity IN ('info','warning','critical')),
        ip          TEXT,
        detail_json TEXT NOT NULL DEFAULT '{}',
        created_at  TEXT NOT NULL
      );

      CREATE INDEX idx_security_events_time ON security_events(created_at DESC);
      CREATE INDEX idx_security_events_org ON security_events(org_id, created_at DESC);
    `);

    /* ── Endpoints gain an owning project ──────────────────────────────────
     *
     * SQLite cannot add a NOT NULL column with a foreign key to a populated
     * table, so the column arrives nullable, gets backfilled below, and the
     * constraint is enforced by the table rebuild that follows.
     */
    db.exec(`ALTER TABLE endpoints ADD COLUMN project_id TEXT REFERENCES projects(id)`);

    /* ── Backfill: adopt whatever this installation already has ──────────── */

    const now = new Date().toISOString();
    const orphanCount = (
      db.prepare("SELECT COUNT(*) AS n FROM endpoints WHERE project_id IS NULL").get() as {
        n: number;
      }
    ).n;

    // A brand-new database has nothing to adopt; bootstrapping an account there is
    // the application's job at first sign-up, not the migration's.
    if (orphanCount > 0) {
      const userId = "usr_bootstrap0";
      const orgId = "org_default0000";
      const projectId = "prj_default0000";
      const email = process.env.BOOTSTRAP_EMAIL?.trim() || "admin@localhost";

      db.prepare(
        `INSERT INTO users (id, email, email_lower, name, password_hash, is_active,
                            is_bootstrap, created_at, updated_at)
         VALUES (?, ?, ?, 'Administrator', NULL, 1, 1, ?, ?)`,
      ).run(userId, email, email.toLowerCase(), now, now);

      db.prepare(
        "INSERT INTO organizations (id, name, slug, created_at) VALUES (?, 'Default', 'default', ?)",
      ).run(orgId, now);

      db.prepare(
        `INSERT INTO memberships (id, org_id, user_id, role, created_at)
         VALUES ('mem_bootstrap0', ?, ?, 'owner', ?)`,
      ).run(orgId, userId, now);

      db.prepare(
        `INSERT INTO projects (id, org_id, name, slug, created_at)
         VALUES (?, ?, 'Default', 'default', ?)`,
      ).run(projectId, orgId, now);

      db.prepare("UPDATE endpoints SET project_id = ? WHERE project_id IS NULL").run(projectId);
    }

    /* ── Rebuild endpoints so project_id is NOT NULL and cascades ──────────
     *
     * SQLite has no ALTER COLUMN. The supported idiom is create-copy-drop-rename,
     * which is safe here because the runner wraps this in a transaction with
     * foreign keys deferred.
     */
    db.exec(`
      CREATE TABLE endpoints_new (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name        TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
        slug        TEXT NOT NULL UNIQUE,
        forward_url TEXT,
        created_at  TEXT NOT NULL
      );

      INSERT INTO endpoints_new (id, project_id, name, slug, forward_url, created_at)
        SELECT id, project_id, name, slug, forward_url, created_at
          FROM endpoints
         WHERE project_id IS NOT NULL;

      DROP TABLE endpoints;
      ALTER TABLE endpoints_new RENAME TO endpoints;

      CREATE INDEX idx_endpoints_slug ON endpoints(slug);
      CREATE INDEX idx_endpoints_project ON endpoints(project_id);
    `);

    /* Analytics scans requests by time across a project's endpoints. */
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_requests_time ON requests(received_at DESC);
      CREATE INDEX IF NOT EXISTS idx_requests_forward
        ON requests(endpoint_id, forward_status, received_at DESC);
    `);
  },
};
