# Hookwell 2.0 — multi-tenant design

This document records the decisions that turn Hookwell from a single-admin tool
into a multi-tenant product, and — more importantly — how every existing
installation keeps working through the change.

## 1. The compatibility problem

Hookwell 1.0 has exactly one authentication principal: whoever holds
`ADMIN_TOKEN`. Endpoints belong to nobody, because there was nobody to belong to.

Adding accounts, teams, and projects means every endpoint now needs an owner. The
requirement "do not remove existing functionality" makes this the central
constraint, not an afterthought.

### The strategy: bootstrap, don't break

On first boot after upgrading, if the database has no users:

1. Create an owner account. Its email comes from `BOOTSTRAP_EMAIL`
   (default `admin@localhost`); its password is set on first sign-in, or it can be
   left password-less and reached only via the legacy token.
2. Create an organisation, "Default", with that user as **Owner**.
3. Create a project, "Default", inside it.
4. **Move every existing endpoint into that project.** Captured requests follow
   their endpoints, so no history is lost.

`ADMIN_TOKEN` keeps working forever as a login method: presenting it issues a
session for the bootstrap owner. A self-hosted user who never wants accounts,
teams, or projects can upgrade and notice nothing except new menu items.

This is the whole reason migration `002` performs a data backfill rather than just
adding tables.

## 2. Tenancy model

```
Organization ──┬── Membership ──── User
               │     (role)
               └── Project ──┬── Endpoint ──── Request
                             ├── ApiKey
                             ├── AlertRule
                             └── NotificationChannel
```

**Organization** is the billing and ownership boundary. **Project** is the
isolation boundary: endpoints, requests, keys, alerts, and settings all belong to
exactly one project. A user sees a project only through a membership in its
organisation.

Roles live on the **membership** (org-wide), with an optional per-project override
in `project_members` for the common "this contractor only touches one project"
case. Effective role = project override if present, else org role.

### Roles and permissions

|                                                    | Owner | Admin | Developer | Viewer |
| -------------------------------------------------- | :---: | :---: | :-------: | :----: |
| View projects, endpoints, requests, analytics      |  ✅   |  ✅   |    ✅     |   ✅   |
| Create/edit/delete endpoints                       |  ✅   |  ✅   |    ✅     |   —    |
| Replay requests, clear history                     |  ✅   |  ✅   |    ✅     |   —    |
| Manage API keys                                    |  ✅   |  ✅   |    ✅¹    |   —    |
| Manage alerts and notification channels            |  ✅   |  ✅   |    ✅     |   —    |
| Create/delete projects                             |  ✅   |  ✅   |     —     |   —    |
| Invite and remove members, change roles            |  ✅   |  ✅²  |     —     |   —    |
| Rename/delete the organisation, transfer ownership |  ✅   |   —   |     —     |   —    |

¹ Developers may create keys scoped to projects they can already write to.
² Admins cannot grant or revoke the Owner role.

Permissions are expressed as `resource:action` strings and resolved through one
matrix in `lib/rbac.ts`. Route handlers ask `requirePermission(...)`; they never
compare role strings themselves, so adding a role is a single-file change.

## 3. Authentication

Three principals, one authorisation path:

| Principal        | Credential                              | Used by                       |
| ---------------- | --------------------------------------- | ----------------------------- |
| **User session** | HMAC-signed cookie carrying the user id | the dashboard                 |
| **Legacy admin** | `ADMIN_TOKEN`                           | existing self-hosted installs |
| **API key**      | `Authorization: Bearer hw_live_…`       | external systems              |

All three resolve to an `AuthContext { userId?, orgId, role, scopes }` before any
handler runs, so permission checks are identical regardless of how the caller
arrived.

**Passwords** use `scrypt` from Node's standard library — no new dependency, and
memory-hard by design. Stored as `scrypt$N$r$p$salt$hash` so parameters can be
raised later without invalidating existing hashes.

**Sessions** stay stateless: the cookie is `v2.<userId>.<expiry>.<hmac>`. The Edge
middleware verifies the signature and expiry only; whether that user still exists,
is active, and has the right role is checked in the Node layer where the database
is reachable. Middleware is a gate, not the authorisation decision.

**Password reset** issues a single-use token, stores only its SHA-256 hash, expires
in one hour, and invalidates every other outstanding reset for that user. Requesting
a reset for an unknown address returns the same response as a known one.

## 4. API keys

Format: `hw_live_<8-char public prefix>_<32-char secret>`. Only the prefix and a
SHA-256 hash of the whole key are stored — the plaintext is shown once, at creation,
and is unrecoverable afterwards.

Keys carry explicit scopes (`endpoints:read`, `endpoints:write`, `requests:read`,
`requests:write`, `analytics:read`, `projects:read`) intersected with the creator's
own permissions, so a key can never exceed the authority of whoever made it.

**Rotation** creates a successor key, records `rotated_from`, and puts the old key
into a grace period rather than killing it instantly — otherwise rotation means
downtime for whatever is using it.

## 5. Analytics

Aggregates are computed with SQL over the `requests` table (`COUNT`, `AVG`,
bucketed `strftime`) rather than a separate metrics store. This is deliberate: the
retention cap already bounds the table, so the aggregate query has a bounded input,
and there is no second system to keep consistent.

The limitation is honest and documented: analytics only sees what retention keeps.
A rolled-up `analytics_daily` table for long-horizon history is future work.

Charts are hand-drawn SVG, consistent with the existing decision to own the UI
primitives (`docs/DECISIONS.md` D3), which keeps the dependency count flat.

## 6. Alerts

An evaluator runs after each capture and on a timer:

| Alert                 | Fires when                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Delivery failure**  | a forward attempt fails                                                                                                    |
| **High error rate**   | failure ratio over a window crosses a threshold, with a minimum sample size so one bad request in two does not page anyone |
| **Endpoint downtime** | an endpoint that normally receives traffic goes quiet for longer than its window                                           |
| **Security event**    | failed sign-ins, API key misuse, blocked SSRF targets                                                                      |

Every rule has a cooldown so a broken integration produces one alert, not a
thousand. Delivery goes to notification channels: Slack via incoming webhook (plain
HTTP POST, no dependency) and email via SMTP.

## 7. Storage and "scalable hosting"

**The honest position.** `better-sqlite3` is synchronous and in-process. Postgres
drivers are asynchronous. Making the storage engine swappable therefore means every
repository function returns a Promise, and that change cascades through every route
handler and server component.

Rather than claim scalability the code does not have, Hookwell 2.0:

- keeps SQLite as the engine, and documents its real ceiling (measured, single
  node);
- ships production cloud configuration for the deployments SQLite genuinely
  supports well — a single instance with a persistent volume, replicated to object
  storage with Litestream;
- routes **all** data access through `lib/repo.ts` and its siblings, so no route
  handler contains SQL. That is the precondition for a Postgres adapter, and it is
  already true.

Horizontal scaling remains on the roadmap and is called out as such in the README
rather than implied by a Kubernetes manifest with three replicas that would
silently corrupt data.

## 8. Migrations

Version 1.0 created its schema idempotently with `CREATE TABLE IF NOT EXISTS`. That
does not survive schema _changes_, so 2.0 introduces a real migration runner:
ordered, transactional, recorded in a `migrations` table, applied at boot before
anything reads the database. Migrations never run backwards; a downgrade is a
restore from backup, which is what the deployment guide already tells operators to
take.
