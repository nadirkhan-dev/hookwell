# Roadmap

Nothing here is a promise with a date. It is what we think should come next and why,
so contributors know where help lands well and users know what to expect.

## v1.1 — better forensics

**Inbound signature verification.** Show, on each captured request, whether its
signature actually validates for Stripe, GitHub, Shopify, or Twilio. This is the
single most common question people have while staring at a payload, and it is a
self-contained function per provider — an excellent first contribution.

**Export.** Download an endpoint's history as JSON or HAR, so captures can be
attached to a bug report or replayed by other tooling.

**Custom responses.** Configure the status, headers, and body an endpoint returns.
Some senders behave differently on a `500`, and reproducing that is currently
impossible.

**Request diffing.** Select two captures and see what changed. Invaluable when a
provider quietly alters a payload shape.

## v1.2 — more than one person

**Users and roles.** Real accounts instead of a shared admin token, so a team can
share an instance across trust boundaries.

**Per-endpoint tokens.** Optional inbound authentication for people who want more
than an unguessable URL, and scoped read tokens for CI.

**A Postgres driver.** Behind the existing repository interface — every SQL
statement already lives in `lib/repo.ts` for exactly this reason. This is what
unlocks stateless hosting on Vercel-class platforms and shared team instances.

## v2.0 — delivery you can rely on

**Retry policies.** Exponential backoff and a dead-letter view for forwarding, which
would make Hookwell a reasonable relay rather than strictly an inspector.

**Redis-backed rate limiting.** Required before multiple replicas make sense; the
limiter already sits behind an interface with an injectable clock.

**Notification channels.** Slack, email, or a generic webhook when an endpoint goes
quiet or a forward starts failing.

**Full-text search.** The current `LIKE` scan is fine over a bounded retention
window and would not be over a larger one.

## Explicit non-goals

**A hosted SaaS version.** The entire premise is that your payloads stay on your
infrastructure. Running a hosted tier would undermine the reason to choose this.

**Built-in tunnelling.** `cloudflared` and `ngrok` do it well. Hookwell composes
with them.

**Becoming a queue.** Durable delivery, ordering guarantees, and consumer groups are
a different product. Use a real broker and point Hookwell at it to see what arrived.

**A plugin system.** With five runtime dependencies and a small codebase, forking or
contributing is easier than a plugin API would be — and a plugin API on software
that handles signing secrets is a security surface we do not want.

## Shaping this

Open a [discussion](https://github.com/hookwell/hookwell/discussions) or a feature
request describing the situation you ran into. Problems are more useful to us than
proposed solutions — they often have better solutions than the one first imagined.
