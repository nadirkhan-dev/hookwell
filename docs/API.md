# API Specification — Hookwell v1

Base URL: your deployment origin. All responses are JSON unless noted. Errors: `{"error": string, "issues"?: ZodIssue[]}`.

**Auth model** — Management routes require the session cookie set by `POST /api/auth/login`. Capture routes (`/h/*`) and `GET /api/health` are unauthenticated by design. Unauthenticated management calls → `401 {"error":"unauthorized"}`.

## Auth

### POST /api/auth/login

Body `{"token": string}` → compares to `ADMIN_TOKEN` (timing-safe). Rate limit 10/min/IP.

- `204` + `Set-Cookie: hw_session=…; HttpOnly; SameSite=Lax; Path=/` (`Secure` in production)
- `401 {"error":"invalid_token"}` · `429 {"error":"rate_limited"}`

### POST /api/auth/logout → `204`, cookie cleared.

## Endpoints

### GET /api/endpoints

`200 {"endpoints":[{id,name,slug,forwardUrl,createdAt,requestCount,lastReceivedAt}]}` (newest first)

### POST /api/endpoints

Body `{"name": string(1..80)}` → `201 {"endpoint":{…}}` with generated slug.

### GET /api/endpoints/{id} → `200 {"endpoint":{…}}` · `404`

### PATCH /api/endpoints/{id}

Body (any subset) `{"name"?: string(1..80), "forwardUrl"?: string|null}` — forward URL must be absolute http(s) and pass the SSRF policy. `200 {"endpoint":{…}}` · `400` · `404`

### DELETE /api/endpoints/{id} → `204` (cascades to requests)

### GET /api/endpoints/{id}/requests

Query: `method` (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS), `q` (substring over path/query/utf8 body), `limit` (1–200, default 50), `before` (opaque cursor from previous page).
`200 {"requests":[RequestSummary], "nextCursor": string|null}`
`RequestSummary = {id,method,path,query,contentType,sizeBytes,bodyTruncated,ip,receivedAt,forwardStatus,forwardError,forwardDurationMs}`

### DELETE /api/endpoints/{id}/requests → `204` (clear history; emits `endpoint.cleared`)

### GET /api/endpoints/{id}/stream _(SSE)_

`Content-Type: text/event-stream`. Events (`data:` is JSON):

- `request.new` → full RequestSummary
- `request.updated` → RequestSummary (forward outcome arrived)
- `request.deleted` → `{"id"}`
- `endpoint.cleared` → `{}`
  Heartbeat comment `: hb` every 25 s. Reconnect with `EventSource` default behavior.

## Requests

### GET /api/requests/{id}

`200 {"request": RequestDetail}` — RequestSummary plus `headers: [name,value][]`, `body`, `bodyEncoding: "utf8"|"base64"`, `endpointId`.

### DELETE /api/requests/{id} → `204` (emits `request.deleted`)

### GET /api/requests/{id}/curl → `200 {"curl": string}`

### POST /api/requests/{id}/replay

Body `{"targetUrl": string}` (absolute http(s), SSRF-guarded).

- `200 {"ok":true,"status":number,"durationMs":number}`
- `200 {"ok":false,"error":string,"durationMs":number}` (target unreachable/timeout — the replay attempt itself succeeded)
- `400 {"error":"target_not_allowed"|…}`

## Capture

### ANY /h/{slug}[/{subpath…}]

No auth. Rate limit `CAPTURE_RATE_LIMIT`/min/endpoint. All responses include `Access-Control-Allow-Origin: *`.

- `200 {"ok":true,"id":"rq_…"}` + `X-Hookwell-Request-Id` (`HEAD` → `204` empty)
- `OPTIONS` → `204` + `Access-Control-Allow-Methods/Headers: *` (still captured)
- `404 {"error":"unknown_endpoint"}` · `413 {"ok":false,"id":…, "error":"body_too_large"}` (metadata stored, body dropped) · `429 {"error":"rate_limited"}`

## Ops

### GET /api/health → `200 {"ok":true,"version":string,"uptimeSec":number}` (touches DB)

## Conventions

- Timestamps ISO-8601 UTC. Ids are `ep_`/`rq_`-prefixed base62.
- Mutating management routes are same-origin `fetch` from the dashboard; the session cookie is `SameSite=Lax`, and browsers won't attach it to cross-site `fetch`, which is the CSRF story for v1 (see docs/SECURITY.md §5).
