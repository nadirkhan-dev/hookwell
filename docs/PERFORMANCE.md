# Performance

Every number here was measured, not estimated.

## Reference machine

A deliberately small box, because that is what self-hosted tools actually run on:

|                |                                                                 |
| -------------- | --------------------------------------------------------------- |
| CPU            | **1 vCPU**                                                      |
| Memory         | 4 GB                                                            |
| Node           | 22.22                                                           |
| Build          | `next build` → `output: "standalone"`, `NODE_ENV=production`    |
| Payload        | ~96-byte JSON webhook body                                      |
| Load generator | Node `fetch`, **running on the same single core as the server** |

That last row matters: client and server compete for one core, so these figures
are a floor. A dedicated core, or a load generator on another machine, does
better.

## Capture throughput and latency

| Concurrent senders | Throughput | p50        | p95         | p99      |
| ------------------ | ---------- | ---------- | ----------- | -------- |
| 1                  | 157 req/s  | **3.8 ms** | 13.2 ms     | 48.4 ms  |
| 4                  | 234 req/s  | 14.1 ms    | **37.0 ms** | 82.1 ms  |
| 20                 | 281 req/s  | 59.0 ms    | 131.2 ms    | 186.9 ms |

The non-functional requirement in `docs/PRD.md` — p95 under 50 ms at 100 req/s
on 1 vCPU — holds: at four concurrent senders the server sustains 234 req/s at
a 37 ms p95.

Past roughly 20 concurrent senders the single core saturates and latency becomes
queueing delay rather than work. For context, 281 req/s is far above what a
development or team-internal instance ever sees.

## Reading captured history

Querying a full 500-request retention window, 50 rows per page:

|                                            | p50        | p95     |
| ------------------------------------------ | ---------- | ------- |
| `GET /api/endpoints/:id/requests?limit=50` | **4.9 ms** | 17.3 ms |

The `(endpoint_id, received_at DESC, id DESC)` index covers both the ordering
and the cursor predicate, so paging never sorts at query time.

## What was optimised, and what it bought

### Batched retention pruning — 15× faster inserts

The first implementation pruned inside every insert. That subquery
(`… NOT IN (SELECT id … ORDER BY received_at DESC LIMIT cap)`) walks the entire
retained window on every capture. Measured directly against SQLite: 20,000
inserts, 500-row cap.

| Prune strategy       | insert p50   | insert p95   | inserts/s | rows held |
| -------------------- | ------------ | ------------ | --------- | --------- |
| Every insert         | 0.327 ms     | 0.624 ms     | 1,986     | 500       |
| **Every 50 inserts** | **0.022 ms** | **0.067 ms** | **8,032** | 549       |
| Every 100 inserts    | 0.020 ms     | 0.051 ms     | 10,219    | 599       |

Batching at 50 gives a **15× lower insert p50** for a bounded overshoot of at
most 49 rows. Interval 100 buys little more, so 50 is the setting
(`PRUNE_INTERVAL` in `lib/repo.ts`). The cap is therefore _soft by a documented
amount_: an endpoint holds at most `MAX_REQUESTS_PER_ENDPOINT + 49` rows.

### Forwarding off the response path

The capture acknowledgement is sent before delivery to a forward target begins
(`lib/background.ts`). A deliberately stalled target is covered by a test
asserting the sender is acknowledged in under a second while the target still
has not answered. Without this, one slow downstream service would make every
webhook sender time out and retry.

### Synchronous, in-process SQLite

`better-sqlite3` runs on the Node thread: no connection pool, no serialisation
cost, and no await points between the insert and the prune. WAL journalling
keeps dashboard reads from blocking captures.

### Bounded body reads

The capture path counts bytes as it consumes the request stream and abandons it
the moment `MAX_BODY_BYTES` is crossed, rather than buffering first and checking
after. A sender that omits `Content-Length` cannot force unbounded memory use;
there is a test for exactly that.

## Storage

446 KB on disk for a saturated 500-request endpoint with ~100-byte payloads.
Worst case per endpoint is bounded by
`(MAX_REQUESTS_PER_ENDPOINT + 49) × MAX_BODY_BYTES` — with the defaults, about
550 MB if every request were a full 1 MiB.

## Reproducing the throughput figures

```bash
npm run build
NODE_ENV=production ADMIN_TOKEN=$(openssl rand -hex 24) \
  CAPTURE_RATE_LIMIT=1000000 npm start &
```

Sign in, create an endpoint, then drive its capture URL with a concurrent client
recording per-request latency. Raise `CAPTURE_RATE_LIMIT` first, or the limiter
will (correctly) shed the load you are trying to measure.

## Known limits

- **Single node.** One process, one SQLite file. Scaling out needs the Postgres
  driver and Redis-backed rate limiting from the roadmap.
- **Rate limit windows are per process** and reset on restart.
- **`LIKE` search** scans the retained window. Bounded by retention, so it stays
  fast, but it is not a full-text index.
