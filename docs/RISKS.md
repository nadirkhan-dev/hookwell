# Risk Analysis — Hookwell v1.0

Scored Likelihood × Impact (1–3 each). Owner = maintainers unless noted.

| ID  | Risk                                                         | L   | I   | Score | Mitigation                                                                                                           | Residual                                     |
| --- | ------------------------------------------------------------ | --- | --- | ----- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| R1  | Operator exposes dashboard publicly with weak token          | 2   | 3   | 6     | Boot-time token strength check in production, README hardening section, rate-limited login, uniform auth errors      | Medium — operator responsibility, documented |
| R2  | SSRF into operator's network via replay/forward              | 2   | 3   | 6     | SSRF guard, `FORWARD_ALLOW_PRIVATE=false` hardened mode, redirect re-validation, hop-loop guard                      | Low-medium (DNS rebinding window documented) |
| R3  | Disk fills from hostile senders                              | 2   | 2   | 4     | Body cap + retention prune + rate limit; SQLite WAL checkpointing                                                    | Low                                          |
| R4  | SQLite write contention under burst load                     | 1   | 2   | 2     | Single-process sync driver (no cross-connection locking), WAL, `busy_timeout`, capture path is one short transaction | Low                                          |
| R5  | better-sqlite3 native build fails on exotic platforms        | 2   | 1   | 2     | Prebuilt binaries for common targets; Docker image is the blessed path; build-from-source documented                 | Low                                          |
| R6  | Next.js major upgrade breaks route-handler contracts         | 2   | 2   | 4     | Versions pinned via lockfile; Dependabot PRs gated by full CI incl. smoke + E2E                                      | Low                                          |
| R7  | Sensitive payloads leak via logs/backups                     | 1   | 3   | 3     | Logger never records headers/bodies; docs instruct treating the `/data` volume as secret material                    | Low                                          |
| R8  | In-memory rate limits reset on restart / don't span replicas | 3   | 1   | 3     | Acceptable for single-node design target; Redis-backed limiter listed on roadmap for HA mode                         | Accepted                                     |
| R9  | SSE connections leak on abrupt disconnects                   | 1   | 2   | 2     | Abort-signal cleanup + heartbeat writes surface dead sockets; integration-tested unsubscribe                         | Low                                          |
| R10 | Project appears "done" but unmaintained (community risk)     | 2   | 2   | 4     | CONTRIBUTING + good-first-issue templates, CI that contributors can trust, small dependency surface                  | Medium                                       |
| R11 | Legal/abuse: instance used to collect data unlawfully        | 1   | 2   | 2     | Self-hosted (operator is data controller), no hosted service offered, license disclaimer                             | Accepted                                     |

Review cadence: revisit at every minor release; any new external network call or new unauthenticated surface requires a risk-table update in the same PR.
