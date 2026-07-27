# Software Requirements Specification — Hookwell v1.0

Requirement keywords **MUST / SHOULD / MAY** per RFC 2119. Each requirement is testable; test mapping in docs/TESTING.md.

## 1. Capture (FR-C)

- **FR-C1** The system MUST accept HTTP `GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS` on `/h/{slug}` for any existing endpoint slug.
- **FR-C2** Requests to unknown slugs MUST return `404` with a JSON error and MUST NOT be stored.
- **FR-C3** For each accepted request the system MUST persist: id, endpoint id, method, path (incl. sub-path after the slug), raw query string, header list as exposed by the HTTP runtime (lower-cased names, alphabetical, repeated headers joined per RFC 9110, `set-cookie` values kept separate), body, body encoding flag (`utf8`/`base64`), truncation flag, content type, body size in bytes, source IP, ISO-8601 receive time.
- **FR-C4** Bodies whose declared or actual size exceeds `MAX_BODY_BYTES` MUST NOT be stored; the request MUST be recorded with `body_truncated = 1` and the capture response MUST be `413`.
- **FR-C5** Non-textual content types MUST be stored base64-encoded and round-trip byte-identically on replay.
- **FR-C6** The capture response MUST be JSON `{"ok":true,"id":...}` with header `X-Hookwell-Request-Id`, status `200` (`204` for `HEAD`; `OPTIONS` MUST additionally carry permissive CORS headers). All `/h/*` responses MUST include `Access-Control-Allow-Origin: *`.
- **FR-C7** Capture MUST be rate-limited per endpoint (`CAPTURE_RATE_LIMIT`/min, default 120); excess returns `429` and is not stored.
- **FR-C8** The system MUST bound each endpoint's history to `MAX_REQUESTS_PER_ENDPOINT` newest rows, pruning at least once per `PRUNE_INTERVAL` inserts. Between prunes an endpoint MAY hold up to `MAX_REQUESTS_PER_ENDPOINT + PRUNE_INTERVAL - 1` rows (rationale and measurements: docs/PERFORMANCE.md).
- **FR-C9** A capture MUST emit a real-time event to subscribed dashboard clients within 500 ms.
- **FR-C10** Requests bearing `X-Hookwell-Hops` ≥ 3 MUST be captured but MUST NOT be forwarded (loop guard).

## 2. Endpoints (FR-E)

- **FR-E1** Authenticated users MUST be able to create an endpoint with a display name (1–80 chars); the system generates a unique URL-safe slug.
- **FR-E2** Rename and forward-URL updates MUST be validated (`http(s)` absolute URL or null) and persisted.
- **FR-E3** Deleting an endpoint MUST delete its requests (FK cascade).
- **FR-E4** Listing MUST include request count and last-received time per endpoint.

## 3. Inspection & history (FR-I)

- **FR-I1** History MUST support: filter by method, case-insensitive substring search over path/query/body (utf8 bodies), cursor pagination (`before` = `received_at|id`), limit ≤ 200 (default 50), newest first.
- **FR-I2** Request detail MUST return every field in FR-C3.
- **FR-I3** The system MUST generate a faithful `curl` command for any request (method, URL, headers minus hop-by-hop, body; base64 bodies via `--data-binary` with a note).
- **FR-I4** Single request delete and endpoint-wide clear MUST be available and MUST emit a real-time event.

## 4. Replay & forwarding (FR-F)

- **FR-F1** Replay MUST send the stored method/headers/body to a caller-supplied absolute `http(s)` URL and return `{status, durationMs}` or a structured error. Hop-by-hop and host-specific headers (`host`, `content-length`, `connection`, `accept-encoding`, `transfer-encoding`) MUST be stripped; `X-Hookwell-Replay: 1` MUST be added.
- **FR-F2** Forwarding MUST run off the capture response path, with a 10 s timeout, adding `X-Hookwell-Forwarded: 1` and incrementing `X-Hookwell-Hops`; outcome (`status` or error, duration) MUST be recorded on the request row and pushed as a real-time update.
- **FR-F3** Both replay and forward targets MUST pass the SSRF guard (docs/SECURITY.md §3): scheme ∈ {http, https}; when `FORWARD_ALLOW_PRIVATE=false`, loopback/private/link-local/metadata hosts MUST be rejected, including on each redirect hop (max 3 redirects).

## 5. Auth & sessions (FR-A)

- **FR-A1** All management routes (dashboard pages and `/api/*` except `/api/health`, `/api/auth/login`) MUST require a valid session. Capture routes `/h/*` MUST NOT require a session.
- **FR-A2** Login MUST compare the submitted token to `ADMIN_TOKEN` in constant time and set an HttpOnly, SameSite=Lax, Secure-in-production cookie containing an HMAC-SHA-256-signed expiry (TTL 7 days). No server-side session store.
- **FR-A3** Login MUST be rate-limited per source IP (10/min) and MUST return the same error for wrong token vs unknown token.
- **FR-A4** The server MUST refuse to start in production with a missing or default `ADMIN_TOKEN`.
- **FR-A5** Logout MUST clear the cookie.

## 6. Real-time (FR-R)

- **FR-R1** `GET /api/endpoints/{id}/stream` MUST serve `text/event-stream` with events `request.new`, `request.updated`, `request.deleted`, `endpoint.cleared`, plus a heartbeat comment every 25 s, and MUST release resources on client disconnect.

## 7. Operations (FR-O)

- **FR-O1** `/api/health` MUST return `200 {"ok":true,...}` without auth and MUST touch the database.
- **FR-O2** Every API/capture request SHOULD be logged as one structured line (method, path, status, duration, request id).
- **FR-O3** All configuration MUST come from environment variables documented in `.env.example`; invalid values MUST fail fast with a clear message.

## 8. Constraints

- Single Node.js ≥ 20 process; Next.js App Router; SQLite (better-sqlite3, WAL) as the only datastore; no external services required at runtime.
- TypeScript `strict`; ESLint + Prettier clean; all inputs validated with zod at API boundaries.
- Container runs as non-root; database path is a mounted volume.
