<div align="center">

# Hookwell

**A self-hosted webhook inspector. Capture, inspect, replay, and forward webhooks — without handing your payloads to anyone else.**

[![CI](https://github.com/hookwell/hookwell/actions/workflows/ci.yml/badge.svg)](https://github.com/hookwell/hookwell/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](package.json)
[![Docker](https://img.shields.io/badge/docker-ghcr.io-2496ed.svg)](https://github.com/hookwell/hookwell/pkgs/container/hookwell)

</div>

---

Webhooks are miserable to debug. The sender is a machine you can't breakpoint, the
payload arrives once, and if your handler throws, the evidence is gone. Hosted
inspectors solve that by asking you to post your Stripe signatures, customer
records, and API secrets to somebody else's server.

Hookwell is one small container you run yourself. Point a webhook at it and you get
the request byte-for-byte — every header, the raw body, the source address — plus a
button to replay it at your half-finished handler as many times as it takes.

```bash
docker run -d -p 3000:3000 -v hookwell:/data \
  -e ADMIN_TOKEN=$(openssl rand -hex 24) \
  ghcr.io/hookwell/hookwell:1.0.0
```

Then open <http://localhost:3000>, create an endpoint, and send it something.

---

## Contents

- [What it does](#what-it-does) · [Screenshots](#screenshots) · [Try it in two minutes](#try-it-in-two-minutes)
- [Install](#install) · [Configuration](#configuration) · [Deploy](#deploy)
- [How it works](#how-it-works) · [Project layout](#project-layout) · [Tech stack](#tech-stack)
- [Development](#development) · [Testing](#testing) · [Performance](#performance) · [Security](#security)
- [Roadmap](#roadmap) · [Contributing](#contributing) · [License](#license)

---

## What it does

**Capture anything.** Every HTTP method, any content type. JSON is pretty-printed;
binary payloads are stored base64 and round-trip byte-identically. Sub-paths
(`/h/your-slug/orders/created`) are recorded exactly as the sender wrote them, and
CORS is wide open on capture URLs so browser-side senders work too.

**Watch it arrive.** The dashboard streams new requests over Server-Sent Events.
No refresh button, no polling — a request lands and the row appears.

**Read the evidence.** The request line as it came off the wire, a full header
table, raw and formatted body views, size, content type, source address, and the
exact time it arrived.

**Replay it.** Send any captured request at any target — `http://localhost:4242/webhooks`
while you're mid-refactor — and see the status and latency it came back with. Or copy
the whole thing as a runnable `curl` command.

**Forward it automatically.** Give an endpoint a forward URL and every incoming
request is relayed to it, with the delivery outcome recorded on the row. The
acknowledgement to the original sender goes out _before_ forwarding starts, so a
slow service of yours can never make Stripe time out and retry.

**Keep it yours.** No telemetry, no external calls, no third-party fonts. The
database is a single SQLite file on a volume you control. Retention is capped so it
can't grow without bound, the dashboard is behind an admin token, and outbound
targets pass an SSRF guard.

## Screenshots

> **Note:** these are placeholders. Drop real captures in `docs/images/` and they
> will render here — see [CONTRIBUTING.md](CONTRIBUTING.md#screenshots).

| The tape — live capture feed                                                   | The inspector                                                                      |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| ![Endpoint dashboard showing the live request tape](docs/images/dashboard.png) | ![Request inspector showing headers and formatted JSON](docs/images/inspector.png) |

| Replay and forward                                                          | Light theme                                                |
| --------------------------------------------------------------------------- | ---------------------------------------------------------- |
| ![Replay panel reporting target status and latency](docs/images/replay.png) | ![The dashboard in its light theme](docs/images/light.png) |

## Try it in two minutes

```bash
git clone https://github.com/hookwell/hookwell.git
cd hookwell
cp .env.example .env          # the default token is fine for local development
npm install
npm run dev
```

1. Open <http://localhost:3000>, sign in with the `ADMIN_TOKEN` from your `.env`.
2. Create an endpoint — call it _Stripe billing (dev)_.
3. Copy the capture URL and send it something:

```bash
curl -X POST http://localhost:3000/h/YOUR-SLUG \
  -H 'content-type: application/json' \
  -H 'x-stripe-signature: t=1700000000,v1=abc123' \
  -d '{"event":"invoice.paid","amount":4200,"currency":"usd"}'
```

The request appears in the tape immediately. Click it to see the headers and body,
then open **Deliver** to replay it at your own handler.

Pair it with a tunnel to receive real traffic from the internet:

```bash
cloudflared tunnel --url http://localhost:3000    # or: ngrok http 3000
stripe listen --forward-to https://your-tunnel.example/h/YOUR-SLUG
```

## Install

### Docker Compose (recommended)

```bash
curl -O https://raw.githubusercontent.com/hookwell/hookwell/main/docker-compose.yml
echo "ADMIN_TOKEN=$(openssl rand -hex 24)" > .env
docker compose up -d
```

The compose file ships with a hardening profile already enabled: read-only root
filesystem, all capabilities dropped, `no-new-privileges`, and a healthcheck. State
lives in the `hookwell-data` volume.

### Docker

```bash
docker run -d --name hookwell \
  -p 3000:3000 \
  -v hookwell-data:/data \
  -e ADMIN_TOKEN=$(openssl rand -hex 24) \
  --restart unless-stopped \
  ghcr.io/hookwell/hookwell:1.0.0
```

### From source

```bash
npm ci
npm run build
ADMIN_TOKEN=$(openssl rand -hex 24) npm start
```

Requires Node ≥ 20. Full instructions, including reverse proxies and backups, are in
[docs/INSTALL.md](docs/INSTALL.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Configuration

Every setting is an environment variable. Invalid values fail at startup with a
message that says what to fix, rather than surfacing later as a mystery error.

| Variable                    | Default                                                 | What it does                                                                                                                                                                 |
| --------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_TOKEN`               | _(required)_                                            | Signs you in. **In production the server refuses to boot** if this is missing, shorter than 16 characters, or a known placeholder. Generate one with `openssl rand -hex 24`. |
| `SESSION_SECRET`            | derived from `ADMIN_TOKEN`                              | Signs session cookies. Set it if you want to rotate the admin token without ending every session.                                                                            |
| `HOOKWELL_DB_PATH`          | `./data/hookwell.db` <br> `/data/hookwell.db` in Docker | Where the SQLite file lives. The directory is created if missing.                                                                                                            |
| `MAX_REQUESTS_PER_ENDPOINT` | `500`                                                   | Retention cap. Oldest requests are pruned as new ones arrive.                                                                                                                |
| `MAX_BODY_BYTES`            | `1048576` (1 MiB)                                       | Bodies larger than this are refused with `413`. The request is still recorded, marked as truncated.                                                                          |
| `CAPTURE_RATE_LIMIT`        | `120`                                                   | Captures per minute, per endpoint. Excess gets `429`.                                                                                                                        |
| `FORWARD_ALLOW_PRIVATE`     | `true`                                                  | Whether replay and forward targets may be on private networks. **Set `false` on any instance others can reach** — see [Security](#security).                                 |
| `PORT`                      | `3000`                                                  | Listen port.                                                                                                                                                                 |

## Deploy

Hookwell is a single stateful Node process with a local database, so it wants a
platform that gives it a persistent disk: a VPS with Docker, Fly.io with a volume,
Railway, Render, or any Kubernetes cluster with a PVC.

It will **not** work unmodified on Vercel, Netlify, or Cloudflare Workers — those
run stateless functions with ephemeral filesystems, and a webhook inspector whose
storage disappears between invocations is not a webhook inspector. Swapping the
repository layer for Postgres is the path there; it's on the [roadmap](#roadmap).

[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) has worked examples for Compose behind
Caddy and nginx, Fly.io, and Kubernetes, plus backup and upgrade procedure.

## How it works

```
                                    ┌─────────────────────────────────────┐
  Stripe · GitHub · Twilio          │        Hookwell container           │
  your own services  ──POST /h/…──▶ │                                     │
                                    │  capture ─▶ SQLite (WAL) ─▶ event   │
  your browser  ──────dashboard───▶ │     │                        bus    │
                 ◀────SSE stream────┤     │                         │     │
                                    │     └── background ──┐        ▼     │
                                    │                      │   dashboard  │
                                    └──────────────────────┼──────────────┘
                                                           ▼
                                                  your forward target
```

One process serves the dashboard, the management API, the capture endpoint, and the
event stream. The capture path does one SQLite transaction and no network I/O before
responding; forwarding happens afterwards, off the response path.

Architecture, database schema, and the reasoning behind each choice — including why
SQLite instead of Postgres and why a single service instead of a split API tier —
are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
[docs/DECISIONS.md](docs/DECISIONS.md).

## Project layout

```
hookwell/
├── app/                        Next.js App Router
│   ├── h/[slug]/               capture routes (no auth, permissive CORS)
│   ├── api/                    management API — endpoints, requests, auth, health, SSE
│   ├── (dashboard)/            dashboard pages (server components)
│   └── login/
├── components/                 client UI — tape feed, inspector, forms, primitives
├── lib/                        the domain layer; no framework imports
│   ├── capture.ts              request → stored record
│   ├── forward.ts  replay.ts   outbound delivery
│   ├── repo.ts     db.ts       every SQL statement lives here
│   ├── ssrf.ts     session.ts  security primitives
│   └── …                       env, events, ratelimit, curl, http, log, validation
├── middleware.ts               default-deny authentication gate (Edge runtime)
├── instrumentation.ts          startup configuration checks
├── tests/                      unit + integration (Vitest)
├── e2e/                        browser specs (Playwright)
├── scripts/smoke.sh            black-box journey over real HTTP
└── docs/                       PRD, SRS, architecture, API, security, testing, …
```

The dependency rule is one-way: `app/` → `lib/`, and `lib/` imports nothing from
`app/` or `components/`. That's what keeps the storage engine swappable.

## Tech stack

**Next.js 15** (App Router) · **React 19** · **TypeScript** in `strict` mode with
`noUncheckedIndexedAccess` · **Tailwind CSS v4** · **SQLite** via `better-sqlite3` ·
**Zod** for every API boundary · **Vitest** · **Playwright** · **Docker**.

Five runtime dependencies, total. Fonts (Space Grotesk, IBM Plex Mono) are
self-hosted from npm — no CDN, no external request, works air-gapped.

## Development

```bash
npm run dev            # development server on :3000
npm run lint           # ESLint
npm run typecheck      # tsc --noEmit
npm run test           # unit + integration
npm run test:watch
npm run smoke          # black-box journey (run npm run build first)
npm run test:e2e       # Playwright (npx playwright install once)
npm run format         # Prettier
npm run verify         # lint + typecheck + test + build — the release gate
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org); Husky
runs formatting and lint checks before each one.

## Testing

| Layer                          | What it covers                                                                                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Unit** (Vitest)              | ids, sessions, rate limiting, SSRF classification, curl generation, header handling, formatting                                                                                                               |
| **Integration** (Vitest)       | route handlers invoked as real functions against a real temp SQLite database — capture, endpoints, history, pagination, retention, replay and forwarding against live `node:http` sinks, auth middleware, SSE |
| **Smoke** (`scripts/smoke.sh`) | 40 assertions walking the whole journey against a production build over real HTTP                                                                                                                             |
| **Browser** (Playwright)       | sign-in, live feed, inspector, replay, filters, theming, on desktop and mobile viewports                                                                                                                      |

Current state on the reference machine:

```
143 tests passed   ·   lib/ coverage: 91.1% lines, 87.9% branches
40/40 smoke assertions passed against a production build
0 TypeScript errors · 0 lint errors · 0 npm audit vulnerabilities
```

Strategy and requirement traceability: [docs/TESTING.md](docs/TESTING.md).

## Performance

Measured on **1 vCPU**, with the load generator competing for the same core:

| Concurrent senders | Throughput | p50        | p95         |
| ------------------ | ---------- | ---------- | ----------- |
| 1                  | 157 req/s  | **3.8 ms** | 13.2 ms     |
| 4                  | 234 req/s  | 14.1 ms    | **37.0 ms** |
| 20                 | 281 req/s  | 59.0 ms    | 131.2 ms    |

Reading a full 500-request history page: 4.9 ms p50.

Batching the retention prune made inserts **15× faster** (0.327 ms → 0.022 ms p50).
The method, the raw numbers, and the trade-offs are in
[docs/PERFORMANCE.md](docs/PERFORMANCE.md).

## Security

Hookwell holds exactly the data you should be most careful with: signing secrets,
personal data, and auth headers. The design takes that seriously.

- **Default-deny authentication.** `middleware.ts` protects everything; the public
  surface is a short explicit allow-list. Sessions are HMAC-signed, HttpOnly,
  SameSite=Lax cookies with no server-side store.
- **The server refuses to start** in production with a weak or default admin token.
- **SSRF guard** on every replay and forward target, re-checked on each redirect hop.
  With `FORWARD_ALLOW_PRIVATE=false` it blocks loopback, RFC1918, link-local,
  carrier-grade NAT, and cloud metadata addresses — including hostnames that
  _resolve_ into those ranges.
- **Forward loop guard** via a hop counter, so two instances pointed at each other
  can't spin.
- **Bounded everything**: body size, retention, capture rate, login attempts.
- **No `dangerouslySetInnerHTML`** anywhere — hostile payloads render as text.
  Logs record method, path, status, and duration only, never headers or bodies.
- **Non-root container**, read-only root filesystem, no telemetry.

> **Capture URLs are unauthenticated by design** — that's what makes them useful.
> Anyone who learns a slug can _send_ data to it; only an authenticated session can
> _read_ it.

Threat model, controls, and accepted risks: [docs/SECURITY.md](docs/SECURITY.md).
To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Roadmap

**v1.1** — inbound signature verification (Stripe, GitHub, Shopify) shown per
request · export an endpoint's history as JSON/HAR · configurable custom responses.

**v1.2** — multiple users with roles · per-endpoint API tokens · a Postgres driver
behind the existing repository interface, unlocking stateless hosting.

**v2.0** — retry policies with backoff for forwarding · Redis-backed rate limiting
for multi-replica deployments · notification channels.

**Explicit non-goals**: a hosted SaaS version, and built-in tunnelling — Hookwell
pairs well with `cloudflared` and `ngrok` rather than reimplementing them.

Full list with rationale: [docs/ROADMAP.md](docs/ROADMAP.md).

## Contributing

Contributions are genuinely welcome, especially bug reports with a reproduction.
[CONTRIBUTING.md](CONTRIBUTING.md) covers the setup, the architecture rules a change
should respect, and what a good pull request looks like. Everyone participating is
expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

Good places to start: issues labelled `good first issue`, extra webhook-provider
signature verifiers, and additional Playwright coverage.

## FAQ

**Is this a webhook.site clone?** It solves the same problem, but self-hosted is
the point: your payloads never leave your infrastructure, nothing expires, and
there's no rate-limited free tier.

**Can I use it in production?** As a debugging and inspection tool for your team,
yes. It is not a message broker — it deliberately does not guarantee delivery,
retry with backoff, or persist beyond the retention cap.

**Does it need Postgres or Redis?** No. One container, one file, no other services.

More: [docs/FAQ.md](docs/FAQ.md).

## License

[MIT](LICENSE) © Hookwell contributors.
