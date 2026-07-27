# Release notes — Hookwell 1.0.0

**Released 23 July 2026**

The first release. Hookwell is a self-hosted webhook inspector: capture, inspect,
replay, and forward webhooks without sending your payloads to a third party.

```bash
docker run -d -p 3000:3000 -v hookwell:/data \
  -e ADMIN_TOKEN=$(openssl rand -hex 24) \
  ghcr.io/hookwell/hookwell:1.0.0
```

A full feature list is in the [changelog](../CHANGELOG.md). This document records
what was verified before the release and how.

## Verification report

Run on the reference machine (1 vCPU, 4 GB, Node 22.22, Linux).

| Gate                  | Command                                     | Result                                                          |
| --------------------- | ------------------------------------------- | --------------------------------------------------------------- |
| Formatting            | `npx prettier --check .`                    | **pass** — all files conform                                    |
| Lint                  | `npm run lint`                              | **pass** — 0 errors, 0 warnings                                 |
| Types                 | `npm run typecheck`                         | **pass** — 0 errors under `strict` + `noUncheckedIndexedAccess` |
| Unit + integration    | `npm run test`                              | **143 passed**, 12 files, 0 failures                            |
| Coverage (`lib/`)     | `npm run test -- --coverage`                | **91.1% lines**, 87.9% branches, 90.5% functions                |
| Production build      | `npm run build`                             | **pass** — 17 routes compiled                                   |
| Black-box smoke       | `npm run smoke`                             | **40/40 assertions passed**                                     |
| Dependency audit      | `npm audit`                                 | **0 vulnerabilities** (production and development trees)        |
| Standalone runtime    | `node .next/standalone/server.js`           | **verified** serving health, auth, capture, and dashboard       |
| Production boot guard | weak `ADMIN_TOKEN` in `NODE_ENV=production` | **verified** — server refuses to start                          |

**Verified in CI, not on the reference machine:** the Docker image build (no Docker
daemon available locally) and the Playwright browser suite (browser downloads are
blocked by the reference machine's network policy). Both are fully configured and
run on every pull request — see `.github/workflows/ci.yml`.

### What the 143 tests cover

Capture across every HTTP method, sub-paths, binary and multi-byte payloads,
malformed UTF-8 falling back to base64, oversized bodies with and without
`Content-Length`, per-endpoint rate limiting; endpoint CRUD and validation; history
filtering, case-insensitive search, SQL wildcard escaping, cursor pagination
stability under concurrent inserts, retention bounds and eviction order; replay and
forwarding against live HTTP servers including redirects, redirect limits, timeouts,
header stripping, and loop guards; authentication middleware across every route,
session forgery and expiry, login rate limiting; the SSE stream including per-endpoint
filtering and subscription cleanup.

## Security checklist

| Control                                                                   | Status | Where                                                        |
| ------------------------------------------------------------------------- | ------ | ------------------------------------------------------------ |
| Default-deny authentication on all management routes                      | ✅     | `middleware.ts`, `tests/integration/auth-stream.test.ts`     |
| Session cookies HMAC-signed, HttpOnly, SameSite=Lax, Secure in production | ✅     | `lib/session.ts`, verified on the wire by `scripts/smoke.sh` |
| Constant-time admin token comparison                                      | ✅     | `lib/session.ts`                                             |
| Production boot refused with a weak or default token                      | ✅     | `instrumentation.ts`, verified in the real runtime           |
| Login rate limiting, uniform failure responses                            | ✅     | `app/api/auth/login/route.ts`                                |
| SSRF guard on every outbound target, re-checked per redirect hop          | ✅     | `lib/ssrf.ts`, `tests/unit/ssrf.test.ts`                     |
| Forward loop guard via hop counter                                        | ✅     | `lib/capture.ts`                                             |
| All API input validated with Zod; unknown keys stripped                   | ✅     | `lib/validation.ts`                                          |
| Body size ceiling enforced while streaming, not after buffering           | ✅     | `lib/capture.ts`                                             |
| Bounded retention per endpoint                                            | ✅     | `lib/repo.ts`                                                |
| Header injection via replay prevented                                     | ✅     | `lib/http.ts`, `tests/unit/http.test.ts`                     |
| Shell injection via curl export prevented                                 | ✅     | `lib/curl.ts`, `tests/unit/curl.test.ts`                     |
| No `dangerouslySetInnerHTML` on captured content                          | ✅     | `components/JsonView.tsx`                                    |
| Open redirect on sign-in return path prevented                            | ✅     | `app/login/page.tsx`                                         |
| Logs exclude payloads, headers, and secrets                               | ✅     | `lib/log.ts`                                                 |
| Container runs as non-root, read-only root filesystem                     | ✅     | `Dockerfile`, `docker-compose.yml`, asserted in CI           |
| No telemetry, no external network calls at runtime                        | ✅     | fonts vendored from npm                                      |
| Dependencies free of known vulnerabilities                                | ✅     | `npm audit`, Dependabot enabled                              |

Accepted residual risks are documented in [SECURITY.md](SECURITY.md) §5 — chiefly
that capture URLs are unauthenticated by design, and the DNS-rebinding window
inherent to any SSRF allow-list.

## Performance summary

Measured on 1 vCPU with the load generator sharing the same core:

| Concurrent senders | Throughput | p50     | p95      |
| ------------------ | ---------- | ------- | -------- |
| 1                  | 157 req/s  | 3.8 ms  | 13.2 ms  |
| 4                  | 234 req/s  | 14.1 ms | 37.0 ms  |
| 20                 | 281 req/s  | 59.0 ms | 131.2 ms |

Reading a full 500-request history page: 4.9 ms p50, 17.3 ms p95.

The one significant optimisation this release: batching the retention prune made
inserts **15× faster** (0.327 ms → 0.022 ms p50, 1,986 → 8,032 inserts/s). Method
and raw figures in [PERFORMANCE.md](PERFORMANCE.md).

## Known limitations

- **Single node.** One process, one SQLite file. Horizontal scaling needs the
  Postgres driver and Redis-backed rate limiting on the roadmap.
- **One shared admin token.** No per-user accounts until v1.2.
- **Rate limit windows are per process** and reset on restart.
- **Headers are recorded as the HTTP runtime exposes them** — lower-cased, sorted,
  duplicates joined per RFC 9110 — not in byte-exact wire order. `Set-Cookie` values
  are preserved individually.
- **Will not run unmodified** on stateless platforms (Vercel, Netlify, Workers).

## Upgrading

Nothing to do — this is the first release. Schema version 1.

## Thanks

To everyone who has ever tried to debug a webhook by adding `console.log` to a
handler and redeploying. This is for you.
