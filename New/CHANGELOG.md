# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Nothing yet.

## [1.0.0] — 2026-07-23

First release.

### Added

**Capture**
- Capture URLs at `/h/{slug}` accepting every HTTP method, any content type, with
  permissive CORS so browser-based senders work.
- Sub-path capture (`/h/{slug}/orders/created`), recorded exactly as sent.
- Binary payloads stored base64 and replayed byte-identically; text payloads that
  turn out not to be valid UTF-8 fall back to base64 rather than being corrupted.
- Per-endpoint capture rate limiting and a hard body-size ceiling, enforced while
  the request stream is consumed rather than after buffering.

**Inspecting**
- Live request feed over Server-Sent Events — no polling, no refresh.
- Request inspector: wire-format request line, full header table, raw and formatted
  body views, size, content type, source address, and arrival time.
- Filter by HTTP method and search across paths, query strings, and text bodies.
- Cursor pagination that stays stable while new requests arrive.
- Export any captured request as a runnable `curl` command.

**Delivering**
- Replay any captured request at any target, reporting status and latency.
- Per-endpoint automatic forwarding with the delivery outcome recorded on the
  request, acknowledged to the original sender before delivery begins.
- Redirect following with the SSRF guard re-run on every hop, and a hop counter that
  stops forwarding loops.

**Operating**
- Single container, single SQLite file, no external services.
- Admin-token sign-in with HMAC-signed, HttpOnly session cookies and default-deny
  route protection.
- The server refuses to start in production with a weak or default admin token.
- SSRF guard covering loopback, RFC1918, link-local, carrier-grade NAT, and cloud
  metadata addresses, including hostnames resolving into them.
- Bounded retention, structured request logging that never records payloads,
  `/api/health`, and a non-root container image with a hardened Compose profile.

**Interface**
- Dark and light themes with no flash on load, responsive to mobile, keyboard
  navigable, and respecting `prefers-reduced-motion`.
- Considered empty, loading, and error states throughout.

### Performance

- Retention pruning is batched rather than run on every insert, making inserts
  roughly **15× faster** (0.327 ms → 0.022 ms p50). The cap is correspondingly soft
  by at most 49 rows, which is documented and tested.
- Measured on 1 vCPU: 3.8 ms p50 unloaded, 37 ms p95 at 234 req/s, 281 req/s peak.

### Security

- Ships on Next.js 15.5.21, with `sharp` and `postcss` pinned to patched versions
  through npm overrides. `npm audit` reports zero vulnerabilities for both
  production and development dependency trees.

[Unreleased]: https://github.com/hookwell/hookwell/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/hookwell/hookwell/releases/tag/v1.0.0
