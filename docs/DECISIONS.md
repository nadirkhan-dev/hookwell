# Engineering Decisions — Hookwell

Short ADR-style records. Status: all **Accepted** for v1.0.

## D1 — Single Next.js process instead of Next.js + NestJS split

A self-hosted tool wins or dies on `docker compose up` working in one shot. One process = one image, one port, one health check, and RSC pages can read the repository layer directly with zero internal HTTP. The domain layer (`lib/`) is framework-agnostic and small, so extracting a dedicated API service later is a refactor, not a rewrite. **Trade-off:** no independent scaling of capture vs UI; acceptable at the single-node design target.

## D2 — SQLite (better-sqlite3) instead of PostgreSQL + Prisma

The datastore requirement is: embedded, zero-config, restart-safe, fast point writes, bounded size. SQLite in WAL mode is the canonical answer for self-hosted single-node tools (cf. the pattern proven by Uptime Kuma, Miniflux-class software). better-sqlite3's synchronous API removes async interleaving hazards on the capture hot path and benchmarks faster than the async drivers for this shape. Prisma adds a query engine binary, migration daemon and cold-start cost without paying rent here; the hand-written repository layer is ~200 lines and fully typed. **Trade-off:** no horizontal write scaling and no managed-DB story in v1; a Postgres driver behind the same repository interface is the designated path if HA mode lands (see roadmap).

## D3 — Hand-rolled UI primitives instead of the shadcn/ui generator

The dashboard needs ~10 primitives (button, input, badge, card, tabs, dialog-ish panels). Owning them keeps the dependency tree tiny, lets the design tokens (indigo-ink / amber-signal, IBM Plex) be first-class rather than themed-over, and avoids generator churn in a repo meant to be read by contributors. Radix-quality focus management is preserved where it matters (explicit focus rings, Escape handling, semantic roles).

## D4 — Cookie sessions signed with Web Crypto, no session store

Single-admin product ⇒ stateful session storage is pure overhead. An HMAC-signed expiry cookie is verifiable in Edge middleware (Web Crypto only), survives restarts, and revokes globally by rotating the token/secret. **Trade-off:** no per-device revocation list; acceptable at this trust model.

## D5 — Vendored IBM Plex fonts, no CDN

Self-hosted means air-gap-friendly: no runtime or build-time calls to font CDNs. IBM Plex (OFL) is committed under `public/fonts` with licenses. Also removes a tracking surface.

## D6 — In-memory rate limiting

Correct for a single process; the limiter is behind an interface with an injectable clock so a Redis implementation can slot in for a future HA mode without touching call sites.

## D7 — SSE over WebSockets

The feed is strictly server→client; SSE rides plain HTTP (proxy-friendly), auto-reconnects natively via `EventSource`, and needs no extra dependency or upgrade handling in the Next server.

## D8 — Capture responds before forwarding

Webhook senders time out and retry aggressively; the capture ACK must never depend on the operator's downstream target. Delivery outcome is recorded asynchronously and pushed to the UI as `request.updated`.

## D9 — TEXT ids with prefixes (`ep_`, `rq_`)

Debuggability (ids are self-describing in logs), URL-safety, and no sequence-number information leakage; uniqueness from `crypto.randomBytes` (62^10 ≈ 8×10^17 space per prefix).
