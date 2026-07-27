# Contributing to Hookwell

Thanks for being here. Bug reports with a reproduction are the single most useful
thing you can send; small, focused pull requests are the second.

## Getting set up

```bash
git clone https://github.com/hookwell/hookwell.git
cd hookwell
cp .env.example .env
npm install
npm run dev
```

Node ≥ 20. `npm install` compiles `better-sqlite3`, so you need a C++ toolchain
(`build-essential` on Debian/Ubuntu, Xcode command line tools on macOS). If that
fails, developing inside the Docker image works too.

## Before you open a pull request

```bash
npm run verify     # lint + typecheck + tests + build — the same gate CI runs
npm run smoke      # black-box journey against the build you just made
```

If either fails locally it will fail in CI. Formatting and lint also run
automatically on commit via Husky.

## Architecture rules a change should respect

These are what keep the codebase easy to reason about. Deviating is fine if there's
a reason — say so in the pull request.

1. **`lib/` never imports from `app/` or `components/`.** The domain layer stays
   framework-agnostic so the storage engine and the HTTP layer can each be replaced.
2. **All SQL lives in `lib/repo.ts`.** No queries in route handlers or components.
3. **Every API input is validated with Zod** at the route boundary
   (`lib/validation.ts`), not by hand-checking fields.
4. **Every outbound request goes through `lib/ssrf.ts`.** No exceptions — that guard
   is the only thing between a captured payload and someone's internal network.
5. **`lib/session.ts` uses Web Crypto only.** It runs in Edge middleware; a Node
   built-in there breaks authentication everywhere.
6. **Nothing that could contain a payload, header, or secret goes into a log.**
7. **No `dangerouslySetInnerHTML`.** Captured content is hostile input by definition.

## Tests

Every behavioural change needs a test. Where it belongs:

- **`tests/unit/`** — pure functions in `lib/`. Fast, no database.
- **`tests/integration/`** — route handlers called as functions against a real temp
  SQLite database. Use real `node:http` sinks from `tests/helpers.ts` for anything
  involving delivery; please don't mock `fetch`.
- **`e2e/`** — user-visible browser behaviour. Prefer accessible selectors
  (`getByRole`, `getByLabel`) over CSS, so the specs also assert accessibility.
- **`scripts/smoke.sh`** — add an assertion here when you add or change an HTTP
  surface, since it is the only layer that exercises middleware and real cookies.

Each Vitest file gets its own database automatically (`tests/setup.ts`), so tests
don't interfere with each other.

## Commits

[Conventional Commits](https://www.conventionalcommits.org), enforced by commitlint:

```
feat(capture): record the sender's TLS version
fix(ssrf): reject IPv4-mapped IPv6 loopback addresses
docs(readme): explain the retention cap
perf(repo): batch retention pruning
```

Types in use: `feat`, `fix`, `docs`, `perf`, `refactor`, `test`, `build`, `ci`,
`chore`.

## Good first contributions

- **Signature verifiers** for more providers (Stripe, GitHub, Shopify, Twilio) — a
  self-contained function plus tests, no architecture changes needed.
- **Playwright coverage** for flows that only have integration tests today.
- **Documentation** — especially deployment recipes for platforms you actually use.
- Anything labelled [`good first issue`](https://github.com/hookwell/hookwell/labels/good%20first%20issue).

## Screenshots

The README references images in `docs/images/`. If you add or update them:

- Capture at 1440×900, both themes, on a dashboard with realistic traffic.
- Use only synthetic payloads. **Never a real capture** — they contain signing
  secrets and personal data.
- Keep each file under 400 KB (PNG), and update the alt text.

## Reporting security issues

Please don't open a public issue. Follow [SECURITY.md](SECURITY.md).

## Code of Conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
