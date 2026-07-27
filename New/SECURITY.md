# Security policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 1.0.x   | ✅        |
| < 1.0   | ❌        |

## Reporting a vulnerability

**Please do not open a public issue.**

Report privately through
[GitHub Security Advisories](https://github.com/hookwell/hookwell/security/advisories/new).
If that is not possible, email **security@hookwell.dev**.

Please include: what an attacker can do, the steps to reproduce it, the version or
commit you tested, and your configuration (in particular `FORWARD_ALLOW_PRIVATE`).
A proof of concept helps enormously.

### What to expect

|                                            |                                        |
| ------------------------------------------ | -------------------------------------- |
| Acknowledgement                            | within 3 working days                  |
| Initial assessment                         | within 7 days                          |
| Fix for a confirmed high or critical issue | within 30 days, sooner where practical |

We will keep you informed as the fix progresses, credit you in the advisory and
changelog unless you prefer otherwise, and coordinate disclosure with you.

## Scope

**In scope** — authentication and session handling; the SSRF guard on replay and
forward targets; anything that lets an unauthenticated caller read captured data;
injection of any kind; container escape or privilege escalation; secrets appearing
in logs.

**Out of scope** — the fact that capture URLs (`/h/{slug}`) accept unauthenticated
requests. That is the product: anyone who knows a slug can _send_ data to an
endpoint, but only an authenticated session can _read_ what was captured. Also out
of scope: findings that require an attacker to already hold the `ADMIN_TOKEN`, and
misconfiguration of a deployment (for example, exposing an instance publicly with
`FORWARD_ALLOW_PRIVATE=true`) — though we always want to hear if our documentation
led you there.

## Hardening a deployment

1. Generate a strong token: `openssl rand -hex 24`. The server refuses to start in
   production without one.
2. Set `FORWARD_ALLOW_PRIVATE=false` on any instance reachable by people you do not
   fully trust.
3. Terminate TLS in front of it; the session cookie is marked `Secure` in production.
4. Treat the `/data` volume as secret material — it contains captured payloads.
5. Keep the image current. Dependabot and CI keep the upstream tree patched.

The engineering threat model, the full control list, and the accepted residual risks
are documented in [docs/SECURITY.md](docs/SECURITY.md).
