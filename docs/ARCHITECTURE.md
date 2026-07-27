# Architecture & Technical Design — Hookwell

## 1. System overview

Hookwell is a **single-process, self-hosted web application**: one Next.js (App Router) server renders the dashboard, exposes the management API, receives webhooks, and serves Server-Sent Events. State lives in an embedded SQLite database on a volume. This shape is deliberate: the product's core promise is _"one container, your data stays home"_ — see docs/DECISIONS.md for the trade-off analysis (including why not a separate NestJS + Postgres tier for v1).

```mermaid
flowchart LR
    subgraph Internet
        S[Webhook senders<br/>Stripe · GitHub · Twilio · curl]
        B[Operator's browser]
    end
    subgraph "Hookwell container (Node 22)"
        direction TB
        MW[middleware.ts<br/>session check Web Crypto]
        subgraph "Next.js App Router"
            H["/h/[slug] capture route"]
            API["/api/* management routes"]
            SSE["/api/endpoints/[id]/stream SSE"]
            UI[Dashboard RSC + client components]
        end
        CORE["lib/ core<br/>repos · capture · forward · ssrf<br/>ratelimit · session · curl · events"]
        BUS[(EventEmitter bus)]
        DB[(SQLite · WAL<br/>better-sqlite3)]
    end
    T[Forward / replay targets<br/>your services]

    S -- "POST /h/stripe-dev" --> H
    B -- HTTPS --> MW --> UI
    B -- fetch --> API
    B -- EventSource --> SSE
    H --> CORE
    API --> CORE
    CORE --> DB
    CORE -- publish --> BUS -- push --> SSE
    CORE -- "async forward (10s timeout)" --> T
```

## 2. Module map

```
app/
  h/[slug]/route.ts        capture (all methods, no auth, CORS)
  api/auth/…               login / logout
  api/endpoints/…          CRUD, requests list/clear, SSE stream
  api/requests/…           detail, delete, replay, curl
  api/health/route.ts
  (dashboard)/…            RSC pages + layout (auth-gated by middleware)
  login/page.tsx
lib/
  env.ts        validated config (zod), fail-fast
  db.ts         SQLite bootstrap, schema, WAL, global singleton
  repo.ts       prepared-statement data access (endpoints, requests, prune)
  capture.ts    request → record pipeline (body decode, limits, store, emit, forward kickoff)
  forward.ts    async delivery + outcome recording
  replay.ts     replay a stored request to a target
  ssrf.ts       target URL guard (scheme, private ranges, redirect re-check)
  ratelimit.ts  in-memory token buckets (capture, login)
  session.ts    HMAC cookie sign/verify — Web Crypto only (Edge-safe)
  auth.ts       token check (timing-safe), cookie helpers (Node)
  events.ts     process-wide EventEmitter bus
  curl.ts       request → curl command
  http.ts       header utilities, IP extraction, JSON responses
  log.ts        structured one-line logger
  validation.ts zod schemas shared by routes
components/     client UI (feed, inspector, forms, theme…)
```

**Dependency rule:** `app/` → `lib/` → (node/npm). `lib/` never imports from `app/` or `components/`. `session.ts` uses only Web Crypto so `middleware.ts` (Edge runtime) can share it.

## 3. Key flows

**Capture (hot path).** `/h/[slug]` resolves the endpoint (indexed slug lookup) → rate-limit bucket → read body as `ArrayBuffer` with size cap → classify utf8 vs base64 by content type sniff → single-transaction `INSERT` + prune → publish `request.new` → schedule forwarding via queued microtask (never blocks the response) → respond `200` with id. Everything synchronous on the SQLite side (better-sqlite3 is sync and in-process — no await points between insert and prune, so no interleaving hazards).

**Real-time.** SSE handler subscribes to `events` bus filtered by endpoint id, streams JSON events, sends `: hb` comments every 25 s, unsubscribes on `request.signal` abort. The bus is a `globalThis` singleton so dev-mode HMR and route-handler isolation share one instance.

**Forwarding.** `forward.ts` builds the outbound request (stripped hop-by-hop headers, `X-Hookwell-Forwarded`, incremented `X-Hookwell-Hops`), `fetch` with `AbortSignal.timeout(10_000)` and manual redirect handling (≤ 3 hops, SSRF re-check per hop), then records `forward_status`/`forward_error`/`forward_duration_ms` and publishes `request.updated`.

**Sessions.** Cookie value `v1.<exp>.<base64url hmac>`; key = `SESSION_SECRET` or HKDF-style derivation from `ADMIN_TOKEN`. Middleware verifies signature + expiry with `crypto.subtle` and redirects to `/login` (pages) or returns `401` (APIs).

## 4. Database design

SQLite, WAL mode, `foreign_keys=ON`, `busy_timeout=5000`. Schema created idempotently at boot; `schema_meta.version` reserves room for future migrations (v1 = 1).

```sql
CREATE TABLE endpoints (
  id           TEXT PRIMARY KEY,            -- ep_<base62·10>
  name         TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  slug         TEXT NOT NULL UNIQUE,        -- <word>-<word>-<hex4>, URL-safe
  forward_url  TEXT,                        -- nullable, validated http(s)
  created_at   TEXT NOT NULL                -- ISO-8601 UTC
);

CREATE TABLE requests (
  id                  TEXT PRIMARY KEY,     -- rq_<base62·10>
  endpoint_id         TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
  method              TEXT NOT NULL,
  path                TEXT NOT NULL,        -- /h/<slug>[/subpath]
  query               TEXT NOT NULL DEFAULT '',
  headers_json        TEXT NOT NULL,        -- [["name","value"],…] as exposed by the runtime
  body                TEXT NOT NULL DEFAULT '',
  body_encoding       TEXT NOT NULL DEFAULT 'utf8' CHECK(body_encoding IN ('utf8','base64')),
  body_truncated      INTEGER NOT NULL DEFAULT 0,
  content_type        TEXT,
  size_bytes          INTEGER NOT NULL DEFAULT 0,
  ip                  TEXT,
  received_at         TEXT NOT NULL,
  forward_status      INTEGER,              -- HTTP status when forwarded
  forward_error       TEXT,                 -- error string when delivery failed
  forward_duration_ms INTEGER
);

CREATE INDEX idx_requests_endpoint_time ON requests(endpoint_id, received_at DESC, id DESC);
CREATE INDEX idx_endpoints_slug ON endpoints(slug);
```

Pruning: `DELETE FROM requests WHERE endpoint_id=? AND id NOT IN (SELECT id … ORDER BY received_at DESC, id DESC LIMIT ?)`, run inside the insert transaction once per `PRUNE_INTERVAL` (50) inserts per endpoint — pruning on every insert cost 15× the insert itself (docs/PERFORMANCE.md). List pagination uses the same composite ordering with a `(received_at, id)` cursor, so results are stable under concurrent inserts.

Why TEXT ids: request ids embed a millisecond timestamp plus a monotonic counter, so they sort by arrival and break `received_at` ties deterministically; URL-safe, no autoincrement leakage of volume, trivial to generate collision-safely (`crypto.randomBytes`).

## 5. Performance notes

- better-sqlite3 executes on the Node thread: single-digit-µs point queries, no per-request connection cost; WAL keeps readers non-blocking during writes. The capture hot path performs one transaction and zero network I/O.
- Response is sent before forwarding starts; slow targets cannot back-pressure senders.
- SSE fan-out is O(subscribers per endpoint) in-memory callbacks.
- Retention keeps table sizes bounded, so index scans stay small; `LIKE` search operates on a bounded window by design.
- Measured in CI-like conditions via `scripts/smoke.sh` (see docs/TESTING.md → report).

## 6. Error handling & logging

Route handlers wrap work in a shared `handle()` that maps zod issues → `400 {error, issues}`, known domain errors → 4xx, unknown → `500 {error:"internal_error"}` with the stack logged server-side only. `lib/log.ts` prints one JSON line per request (`ts, level, msg, method, path, status, ms, reqId`) — greppable, and structured enough for Loki/CloudWatch ingestion without a logging dependency.

## 7. Front-end architecture

React Server Components fetch initial data straight from `lib/repo` (no self-HTTP); interactive islands (`RequestExplorer`, forms, theme toggle) are client components using `fetch` + `EventSource`. Design system: Tailwind CSS v4 tokens defined in `app/globals.css` (indigo-ink surfaces, amber signal accent, IBM Plex Sans/Mono vendored locally — no external font/CDN calls). Theme = `.dark` class with a no-flash inline script honoring stored preference then `prefers-color-scheme`.
