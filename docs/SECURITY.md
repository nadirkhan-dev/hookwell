# Security Plan — Hookwell

Vulnerability reporting: see the repository root `SECURITY.md` policy. This document is the engineering plan.

## 1. Assets & trust model

- **Assets:** captured payloads (often contain API secrets, signatures, PII), the admin token, the host network (SSRF target), service availability.
- **Trusted:** the operator holding `ADMIN_TOKEN`; the container host.
- **Untrusted:** everyone who can reach `/h/*` (that's the product — capture URLs are unauthenticated, guessable-hard capability URLs), all captured content, all replay/forward targets' behavior.

## 2. Threats → controls

| #   | Threat                              | Control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Dashboard/API data exposure         | Session required on every management surface via `middleware.ts` (default-deny matcher; allowlist: `/login`, `/api/auth/login`, `/api/health`, `/h/*`, static assets). HMAC-SHA-256 signed, HttpOnly, SameSite=Lax cookie; `Secure` in production.                                                                                                                                                                                                                                     |
| T2  | Token brute force                   | ≥ 16-char token enforced at boot in production; timing-safe compare; login rate limit 10/min/IP; uniform error body.                                                                                                                                                                                                                                                                                                                                                                   |
| T3  | SSRF via replay/forward targets     | `lib/ssrf.ts`: http(s) only; with `FORWARD_ALLOW_PRIVATE=false` reject loopback, RFC1918, link-local (incl. 169.254.169.254 metadata), unique-local/IPv6 loopback, `localhost`/`.internal`/`.local` names; DNS resolution of hostnames checked against the same ranges; redirects followed manually (≤3) re-checking every hop. Residual risk: DNS rebinding between check and connect — documented, mitigated by default-deny private ranges and no response body storage on forward. |
| T4  | Forward loops (Hookwell → Hookwell) | `X-Hookwell-Hops` counter; captured requests with hops ≥ 3 are stored but never forwarded.                                                                                                                                                                                                                                                                                                                                                                                             |
| T5  | Storage exhaustion / DoS            | `MAX_BODY_BYTES` cap (413 past it, body not stored), per-endpoint retention prune on write, per-endpoint capture rate limit, login rate limit. SQLite `busy_timeout` prevents lock storms.                                                                                                                                                                                                                                                                                             |
| T6  | Stored XSS from hostile payloads    | React escapes all rendered content; the JSON highlighter builds text nodes only (no `dangerouslySetInnerHTML` anywhere); bodies render inside `<pre>`; headers render as text cells. CSP kept strict-compatible: no inline event handlers, single hashed theme bootstrap script.                                                                                                                                                                                                       |
| T7  | Header/cookie injection via replay  | Outbound header names/values validated by `fetch`'s own `Headers` constructor (throws on CR/LF); hop-by-hop and `host`/`content-length` stripped and recomputed.                                                                                                                                                                                                                                                                                                                       |
| T8  | CSRF on management API              | SameSite=Lax cookie + JSON-only bodies + no state change on GET. Cross-site HTML form posts can't send JSON with credentials attached under Lax for non-top-level requests. Documented as the v1 stance; double-submit token is on the roadmap for multi-user mode.                                                                                                                                                                                                                    |
| T9  | Secrets in logs                     | Logger records method/path/status/duration only — never headers or bodies.                                                                                                                                                                                                                                                                                                                                                                                                             |
| T10 | Supply chain                        | Minimal runtime deps (next, react, react-dom, better-sqlite3, zod); Dependabot weekly; lockfile committed; CI runs `npm audit --omit=dev` as a non-blocking report.                                                                                                                                                                                                                                                                                                                    |
| T11 | Container escape/priv-esc           | Distroless-adjacent runtime: `node:22-bookworm-slim`, non-root `hookwell` user, read-only image layers, writable state confined to the `/data` volume.                                                                                                                                                                                                                                                                                                                                 |

## 3. SSRF policy details

`assertAllowedTarget(url)`:

1. Parse; require `http:`/`https:`; reject credentials in URL.
2. If `FORWARD_ALLOW_PRIVATE=true` (default — Hookwell's primary job is delivering to services on _your_ network): allow after scheme check.
3. Else resolve the hostname (all A/AAAA answers) and reject if **any** address is in: `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `100.64.0.0/10`, `0.0.0.0/8`, `::1/128`, `fc00::/7`, `fe80::/10`, `::ffff:0:0/96`-mapped privates — or if the hostname is `localhost`/`*.localhost`/`*.local`/`*.internal`.
4. On redirect, repeat from step 1 for the new location.

**Deployment guidance:** set `FORWARD_ALLOW_PRIVATE=false` whenever Hookwell runs where reaching internal services would cross a trust boundary (shared VPC, exposed to third parties). Compose file ships a commented hardened profile.

## 4. Secure defaults checklist (release gate)

- [x] Refuses production boot without a strong `ADMIN_TOKEN`
- [x] Cookies HttpOnly + SameSite=Lax (+ Secure in prod)
- [x] Timing-safe token comparison
- [x] All API input zod-validated; unknown keys stripped
- [x] Rate limits on login and capture
- [x] Bounded body size and retention
- [x] SSRF guard with redirect re-validation; hardened mode documented
- [x] No `dangerouslySetInnerHTML`; no `eval`; no dynamic `Function`
- [x] Structured logs exclude payloads and headers
- [x] Non-root container; state on a volume; no telemetry, no external calls at runtime
- [x] `npm audit` (prod deps) clean at release; Dependabot enabled

## 5. Known accepted risks (v1)

1. **Capability URLs**: anyone who learns a slug can send data into it (not read it). Slugs carry ≥ 46 bits of entropy beyond the readable words; per-endpoint inbound signing is on the roadmap.
2. **Lax-cookie CSRF stance** (T8) — acceptable for a single-admin tool; revisit with multi-user.
3. **DNS rebinding window** in hardened SSRF mode (T3) — mitigated, not eliminated; documented for operators.
