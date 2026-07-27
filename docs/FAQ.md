# Frequently asked questions

## What is this for?

Debugging webhooks. You point a sender — Stripe, GitHub, Twilio, a partner's
integration, your own service — at a Hookwell capture URL, and you get the request
exactly as it arrived: every header, the raw body, the source address. Then you
replay it at your handler as many times as it takes to get the code right.

## How is it different from webhook.site or RequestBin?

Those are hosted services. To use one, you post your signing secrets, customer
records, and auth headers to a third party, your data expires on their schedule, and
free tiers rate-limit you.

Hookwell runs on your machine. Nothing leaves your infrastructure, nothing expires
except by your retention setting, and there is no tier.

## Is it a replacement for ngrok or Cloudflare Tunnel?

No, and it deliberately doesn't try to be. Those expose a local port to the
internet; Hookwell records and replays what arrives. They compose well:

```bash
cloudflared tunnel --url http://localhost:3000
stripe listen --forward-to https://your-tunnel.example/h/YOUR-SLUG
```

## Can I use it in production?

As a debugging and inspection tool for your team, yes — that's what it's built for.

It is **not** a message broker or an ingestion pipeline. It does not guarantee
delivery, does not retry with backoff, and prunes history at the retention cap.
If you need durable delivery, put a real queue in the path and use Hookwell to see
what the queue received.

## Do I need Postgres or Redis?

No. One container, one SQLite file, no other services. That is a deliberate design
choice for a self-hosted tool — the reasoning is in
[DECISIONS.md](DECISIONS.md#d2--sqlite-better-sqlite3-instead-of-postgresql--prisma).

## Anyone who knows my capture URL can send data to it. Isn't that a hole?

That's the product. A capture URL has to work without credentials, because you paste
it into Stripe's dashboard or a partner's config where there is nowhere to put a
token.

The important half is that **sending is open, reading is not**. Only an
authenticated session can see what was captured. Slugs carry enough entropy that
guessing one is impractical, and per-endpoint inbound signing is on the roadmap for
people who want it.

## How much traffic can it handle?

On a single vCPU: 281 req/s peak, 3.8 ms p50 unloaded, 37 ms p95 at 234 req/s.
Measurements and method in [PERFORMANCE.md](PERFORMANCE.md). That's far above what a
development or team-internal instance sees.

The default rate limit is 120 captures per minute per endpoint. Raise
`CAPTURE_RATE_LIMIT` if you're load-testing.

## What happens to old requests?

Each endpoint keeps its most recent `MAX_REQUESTS_PER_ENDPOINT` requests (default 500) and prunes the rest as new ones arrive. Pruning runs in batches for speed, so
an endpoint can briefly hold up to 49 rows more than the cap — bounded, documented,
and tested.

Raise the cap if you want more history; storage is bounded by
`(cap + 49) × MAX_BODY_BYTES`.

## Why was my request rejected with 413?

Its body exceeded `MAX_BODY_BYTES` (1 MiB by default). The request is still
recorded — method, headers, size, timing — and flagged as truncated, so you can see
that it arrived. Raise the limit if your payloads are genuinely that large.

## Can it capture binary payloads?

Yes. Anything that isn't valid UTF-8 text is stored base64 and replays
byte-identically. The inspector shows the base64, and the `curl` export writes the
bytes to a file and streams them in rather than trying to inline them.

## Why can't I forward to `localhost` on my deployed instance?

You probably have `FORWARD_ALLOW_PRIVATE=false`, which is correct for an instance
other people can reach — otherwise anyone with access could use your Hookwell as a
proxy into your internal network or cloud metadata service.

Set it to `true` only when reaching your own private services is the point and you
trust everyone who can sign in.

## Can several people use one instance?

Everyone shares the single admin token today, so anyone who can sign in sees
everything. Real accounts with roles are planned for v1.2. For now, run separate
instances for separate trust boundaries.

## My live feed says "Offline"

Something between your browser and Hookwell is buffering the event stream. nginx
needs `proxy_buffering off` on that path; Fly needs `pristine = true`. Recipes are
in [DEPLOYMENT.md](DEPLOYMENT.md).

## How do I back it up?

Use SQLite's own backup command so you get a consistent copy under load — see
[DEPLOYMENT.md](DEPLOYMENT.md#backups). Encrypt the result: it contains every
payload you captured.

## Can I run it on Vercel?

Not unmodified. Vercel runs stateless functions on ephemeral filesystems, so the
database would vanish between invocations. Every SQL statement lives in one file
(`lib/repo.ts`) specifically so a Postgres driver can slot in — that's the v1.2 work
that unlocks stateless hosting.

## Does it phone home?

No. No telemetry, no analytics, no CDN. Fonts are self-hosted from npm, so it works
air-gapped. The only outbound requests Hookwell ever makes are the replays and
forwards you configure.

## How do I reset everything?

Stop the container and delete the volume:

```bash
docker compose down -v
```

Or clear a single endpoint's history from its **Settings** panel.
