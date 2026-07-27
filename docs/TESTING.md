# Testing Strategy — Hookwell

## Layers

| Layer             | Tool                                  | Scope                                                                                                                                                                                                                                                                                                   | Where it runs                                         |
| ----------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Static            | TypeScript `strict`, ESLint, Prettier | whole repo                                                                                                                                                                                                                                                                                              | local + CI                                            |
| Unit              | Vitest                                | pure `lib/` modules: ids, curl builder, SSRF guard, session sign/verify, rate limiter, header utils, env parsing                                                                                                                                                                                        | local + CI                                            |
| Integration       | Vitest                                | App Router **route handlers invoked as functions** with real `NextRequest` objects against a real temp SQLite file per test file: capture pipeline, endpoints CRUD, history/filter/pagination, auth, replay & forward against live in-test `node:http` sink servers, retention, rate limits, loop guard | local + CI                                            |
| Smoke (black-box) | `scripts/smoke.sh`                    | production build → `next start` → full user journey over real HTTP with curl: health → login → create endpoint → capture (JSON, binary, oversized) → list → detail → curl export → replay to sink → forward → clear → delete                                                                            | local + CI                                            |
| E2E (browser)     | Playwright                            | login → create endpoint → send event → live feed shows it → inspector renders → replay UI                                                                                                                                                                                                               | CI (browser binaries are downloaded by the CI runner) |

Rationale: route handlers in the App Router are plain async functions — invoking them directly gives true integration coverage of validation → domain → SQLite → events with millisecond runtimes, while the smoke script and Playwright cover the composed server (middleware, streaming, headers on the wire).

## Conventions

- Each Vitest file gets an isolated database via `HOOKWELL_DB_PATH` pointing into a fresh temp dir (Vitest's per-file module isolation gives each file its own `lib/db` singleton).
- Test env sets `FORWARD_ALLOW_PRIVATE=true` (sinks bind to 127.0.0.1); SSRF unit tests exercise the hardened mode explicitly.
- No mocking of SQLite or `fetch` for happy paths — sinks are real HTTP servers on ephemeral ports; time-dependent logic (rate limiter) takes an injectable clock.
- Coverage target: ≥ 80 % lines on `lib/` (enforced informally; report in CI logs).

## Requirement traceability (spot map)

| Requirement                | Test                                                                  |
| -------------------------- | --------------------------------------------------------------------- |
| FR-C1–C6, C10              | `tests/integration/capture.test.ts`                                   |
| FR-C7 (capture rate limit) | `tests/unit/ratelimit.test.ts` + capture integration                  |
| FR-C8 (retention)          | `tests/integration/retention.test.ts`                                 |
| FR-E1–E4                   | `tests/integration/endpoints.test.ts`                                 |
| FR-I1–I3                   | `tests/integration/history.test.ts`, `tests/unit/curl.test.ts`        |
| FR-F1–F3                   | `tests/integration/replay-forward.test.ts`, `tests/unit/ssrf.test.ts` |
| FR-A1–A5                   | `tests/unit/session.test.ts`, `tests/integration/auth.test.ts`, smoke |
| FR-R1                      | smoke (SSE curl probe) + Playwright live-feed spec                    |
| FR-O1                      | `tests/integration/health.test.ts` + smoke                            |

## Commands

```bash
npm run test          # unit + integration (Vitest)
npm run test:watch
npm run smoke         # requires a prior `npm run build`
npm run test:e2e      # Playwright (run `npx playwright install` once)
npm run verify        # lint + typecheck + test + build  — the release gate
```

## CI

`.github/workflows/ci.yml`: matrix Node 20/22 → install → lint → typecheck → unit/integration → build → smoke; separate jobs for Playwright E2E and `docker build`. A release is tag-driven and requires the full pipeline green.

## Verification report (v1.0.0)

Filled at release time from an actual run — see "Testing report" section in the release notes / final build log. The `verify` gate must show: 0 type errors, 0 lint errors, all tests passed, production build succeeded, smoke journey green.
