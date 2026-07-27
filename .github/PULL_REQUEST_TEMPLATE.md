## What this changes

<!-- A short description, and the issue it closes if there is one. -->

Closes #

## Why

<!-- The problem this solves. If it changes a documented behaviour, say so. -->

## How it was verified

- [ ] `npm run verify` passes (lint, typecheck, tests, build)
- [ ] `npm run smoke` passes against a fresh build
- [ ] New behaviour is covered by a test
- [ ] Documentation updated (`README.md` / `docs/`) if behaviour or configuration changed

## Checklist for changes that touch security

<!-- Delete this section if it does not apply. -->

- [ ] No new unauthenticated route (or `docs/SECURITY.md` updated to explain why one is safe)
- [ ] No new outbound request that skips `lib/ssrf.ts`
- [ ] No payload, header, or secret written to logs
- [ ] `docs/RISKS.md` updated if the risk surface changed
