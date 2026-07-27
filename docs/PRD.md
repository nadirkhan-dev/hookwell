# Product Requirements Document — Hookwell

**Version 1.0 · July 2026 · Status: Approved for build**

## 1. Problem statement

Every developer who integrates a third-party service (Stripe, GitHub, Twilio, Shopify, CI systems, IoT devices) has to receive **webhooks** — and webhooks are miserable to debug:

- The sender is a remote machine; you can't set a breakpoint in it.
- Payloads arrive once. If your handler crashes, the evidence is gone.
- Local dev machines aren't reachable from the internet without tunnels.
- Hosted inspectors (webhook.site, RequestBin successors) are third-party SaaS: payloads often contain secrets, PII, and signatures you should not send to someone else's server, and free tiers expire your data.

Developers need a place they control where webhooks can land, be inspected byte-for-byte, be replayed against a work-in-progress handler, and be forwarded automatically to a service on their own network.

## 2. Product vision

**Hookwell is a self-hosted webhook inspector: a well where your webhooks land.** One small Docker container gives a team capture URLs, a live dashboard, full request forensics (headers, raw body, query, source IP), one-click replay to any target, and per-endpoint auto-forwarding — with the data never leaving their infrastructure.

## 3. Goals and non-goals

**Goals (v1.0)**

1. Capture any HTTP request (all methods, any content type, binary-safe) with zero sender configuration.
2. Present captured traffic in real time with professional forensics UI.
3. Replay any captured request to an arbitrary target URL.
4. Auto-forward incoming requests per endpoint and record the delivery outcome.
5. Deploy with one `docker compose up` — no external database required.
6. Be safe by default: authenticated dashboard, SSRF guard, rate limits, bounded storage.

**Non-goals (v1.0)** — multi-user accounts/RBAC, hosted SaaS mode, request mocking/custom responses, public tunneling (pairs well with ngrok/cloudflared but is out of scope), notification channels, clustering. See ROADMAP in README.

## 4. Personas

| Persona                             | Context                                              | Needs                                                                                               |
| ----------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Dana — backend developer**        | Integrating Stripe billing; runs the API locally     | See exact payloads + signature headers; replay the same event at her handler after each code change |
| **Sam — freelance integrator**      | Builds Shopify/Zapier-style integrations for clients | A capture URL to give a client's system during discovery; keep client payloads off third-party SaaS |
| **Priya — platform/SRE engineer**   | Owns internal service webhooks at a mid-size company | A team-shared, self-hosted inspector inside the VPC; retention limits; a hardened config            |
| **Leo — student / OSS contributor** | Learning HTTP and webhooks                           | See real requests wire-by-wire; simple codebase to read and contribute to                           |

## 5. User stories (v1.0 scope — all must ship)

1. As Dana, I create an endpoint named "stripe-dev" and get a unique capture URL I can paste into the Stripe CLI. _(US-01)_
2. As Dana, when Stripe sends an event, I see it appear in the dashboard within a second, without refreshing. _(US-02)_
3. As Dana, I open a request and see the request line, every header the server received, the query string, the raw body, and pretty-printed JSON. _(US-03)_
4. As Dana, I replay a captured request against `http://localhost:4242/webhooks` and see the response status and latency. _(US-04)_
5. As Priya, I set a forward URL on an endpoint so every incoming request is auto-delivered to an internal service, and I can see whether each delivery succeeded. _(US-05)_
6. As Priya, I log in with an admin token; nobody without it can read captured data. _(US-06)_
7. As Sam, I filter an endpoint's history by HTTP method and search request paths/bodies. _(US-07)_
8. As Sam, I copy any captured request as a ready-to-run `curl` command. _(US-08)_
9. As Priya, storage stays bounded: each endpoint keeps at most N most-recent requests (configurable). _(US-09)_
10. As Leo, I send a sample event with one click to see the tool work before wiring a real sender. _(US-10)_
11. As anyone, I delete a single request, clear an endpoint, or delete an endpoint entirely. _(US-11)_
12. As anyone, I use the dashboard comfortably on a phone, in dark or light mode, with a keyboard. _(US-12)_

## 6. Feature list (v1.0)

- **Endpoints**: create / rename / delete; unique slug; capture URL `/h/{slug}`; per-endpoint forward URL; per-endpoint clear.
- **Capture**: all HTTP methods incl. `OPTIONS`/`HEAD`; permissive CORS on capture routes so browser-side senders work; binary bodies stored base64; oversized bodies recorded as truncated metadata with `413` response; source IP; JSON `{ok,id}` response with `X-Hookwell-Request-Id`.
- **Live feed**: Server-Sent Events per endpoint; "Capturing" indicator; new rows highlighted.
- **Inspector**: wire-format request line; full headers table; query params; raw + pretty JSON body views; metadata (size, content type, IP, time); copy-as-curl.
- **Replay**: send any captured request to a user-supplied target; report status/latency/error; SSRF guard.
- **Forwarding**: async auto-delivery with 10 s timeout, hop-limit loop guard, outcome recorded on the request row.
- **Retention**: per-endpoint cap (default 500), pruned in batches on write.
- **Auth**: single admin token → signed HttpOnly session cookie; login rate-limited.
- **Ops**: `/api/health`; structured request logging; Docker + Compose; SQLite file in a volume.

## 7. Non-functional requirements

| Area          | Requirement                                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Performance   | Capture p95 < 50 ms at 100 req/s on a 1-vCPU container. **Measured: 234 req/s at 37 ms p95, 3.8 ms p50 unloaded, 281 req/s peak** — see docs/PERFORMANCE.md |
| Availability  | Single-node; restart-safe (WAL journal); health endpoint for orchestrators                                                                                  |
| Storage       | Bounded by `(MAX_REQUESTS_PER_ENDPOINT + PRUNE_INTERVAL) × MAX_BODY_BYTES`; defaults 500 (+49 prune slack) × 1 MiB                                          |
| Security      | See docs/SECURITY.md — auth on all management surfaces, SSRF guard, rate limiting, timing-safe token compare, no third-party data egress                    |
| Accessibility | WCAG 2.1 AA intent: semantic HTML, visible focus, keyboard operability, `prefers-reduced-motion` respected, AA contrast in both themes                      |
| Compatibility | Node ≥ 20; evergreen browsers; linux/amd64 + arm64 Docker                                                                                                   |
| Privacy       | All data stays on the operator's host; no telemetry                                                                                                         |

## 8. Success metrics (post-launch)

- Time-to-first-captured-request after `docker compose up` < 3 minutes (docs task-tested).
- GitHub: issues answered < 72 h; CI green on `main`; ≥ 80 % line coverage on `lib/`.

## 9. Release criteria

All user stories US-01…US-12 implemented and covered by automated tests; `npm run verify` (lint + typecheck + unit/integration tests + build) passes; Docker image builds in CI; docs complete per README checklist.
