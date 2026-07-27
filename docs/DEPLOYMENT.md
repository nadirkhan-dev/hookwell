# Deployment

Hookwell is a **stateful single process**: one Node server with a SQLite database on
local disk. Anywhere that gives it a persistent volume and lets it run continuously
will work. Platforms that run stateless functions with ephemeral filesystems will
not, unmodified — see [Where it does not run](#where-it-does-not-run).

## Before you expose an instance

|                                   |                                                                                                                                                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Strong admin token**            | `openssl rand -hex 24`. The server refuses to boot in production without one.                                                                                                                                                                                       |
| **TLS in front**                  | The session cookie is marked `Secure` in production, so sign-in silently fails over plain HTTP on a public hostname.                                                                                                                                                |
| **`FORWARD_ALLOW_PRIVATE=false`** | Set this on any instance others can reach. It blocks replay and forward targets on loopback, RFC1918, link-local, and cloud metadata addresses. Leave it `true` only when reaching your own private services is the whole point and you trust everyone with access. |
| **Back up `/data`**               | It holds every captured payload. Treat it as secret material.                                                                                                                                                                                                       |

## Docker Compose behind Caddy

Caddy is the least fiddly option: automatic TLS, and it streams Server-Sent Events
correctly with no extra configuration.

```yaml
# docker-compose.yml (excerpt — merge with the shipped file)
services:
  hookwell:
    environment:
      ADMIN_TOKEN: ${ADMIN_TOKEN:?set ADMIN_TOKEN}
      FORWARD_ALLOW_PRIVATE: "false"
    expose:
      - "3000"
    # remove the published `ports:` so only Caddy can reach it

  caddy:
    image: caddy:2
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
    depends_on:
      - hookwell

volumes:
  caddy-data:
```

```caddyfile
# Caddyfile
hooks.example.com {
    reverse_proxy hookwell:3000
}
```

## nginx

```nginx
server {
    listen 443 ssl http2;
    server_name hooks.example.com;

    ssl_certificate     /etc/letsencrypt/live/hooks.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/hooks.example.com/privkey.pem;

    # Webhook payloads can be large; keep this at or above MAX_BODY_BYTES so
    # nginx does not reject bodies before Hookwell can record that they arrived.
    client_max_body_size 2m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # Server-sent events through a proxy
    # Buffering is the usual reason a live feed appears frozen.
    location /api/endpoints/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 24h;
    }
}
```

Hookwell reads `X-Forwarded-For` for the source address it displays and for
login rate-limit bucketing. That header is only trustworthy if your proxy sets it —
make sure the proxy overwrites rather than appends to a client-supplied value.

## Fly.io

```toml
# fly.toml
app = "hookwell"
primary_region = "lhr"

[build]
  dockerfile = "Dockerfile"

[env]
  PORT = "3000"
  HOOKWELL_DB_PATH = "/data/hookwell.db"
  FORWARD_ALLOW_PRIVATE = "false"

[[mounts]]
  source = "hookwell_data"
  destination = "/data"

[http_service]
  internal_port = 3000
  force_https = true
  auto_stop_machines = false   # a stopped machine captures nothing
  min_machines_running = 1

  [http_service.http_options.response]
    pristine = true            # do not buffer the event stream

[[http_service.checks]]
  path = "/api/health"
  interval = "30s"
  timeout = "5s"
```

```bash
fly volumes create hookwell_data --size 1
fly secrets set ADMIN_TOKEN="$(openssl rand -hex 24)"
fly deploy
```

Keep it to **one machine**. Two machines mean two SQLite files and two halves of
your traffic.

## Kubernetes

Use a `StatefulSet`, not a `Deployment`, and exactly one replica.

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: hookwell
spec:
  serviceName: hookwell
  replicas: 1
  selector:
    matchLabels: { app: hookwell }
  template:
    metadata:
      labels: { app: hookwell }
    spec:
      securityContext:
        runAsNonRoot: true
        runAsUser: 1001
        fsGroup: 1001
      containers:
        - name: hookwell
          image: ghcr.io/hookwell/hookwell:1.0.0
          ports: [{ containerPort: 3000 }]
          env:
            - name: ADMIN_TOKEN
              valueFrom:
                secretKeyRef: { name: hookwell, key: admin-token }
            - name: FORWARD_ALLOW_PRIVATE
              value: "false"
          volumeMounts:
            - { name: data, mountPath: /data }
          livenessProbe:
            httpGet: { path: /api/health, port: 3000 }
            initialDelaySeconds: 10
            periodSeconds: 30
          readinessProbe:
            httpGet: { path: /api/health, port: 3000 }
            initialDelaySeconds: 5
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: { drop: ["ALL"] }
          resources:
            requests: { cpu: 100m, memory: 128Mi }
            limits: { cpu: "1", memory: 512Mi }
  volumeClaimTemplates:
    - metadata: { name: data }
      spec:
        accessModes: ["ReadWriteOnce"]
        resources: { requests: { storage: 2Gi } }
```

If your ingress buffers responses, disable it for `/api/endpoints/` or the live feed
will stall. On nginx-ingress:
`nginx.ingress.kubernetes.io/proxy-buffering: "off"`.

## Where it does not run

**Vercel, Netlify, Cloudflare Workers, Lambda.** These execute stateless functions
on ephemeral filesystems. A SQLite file written during one invocation is gone by the
next, and long-lived SSE connections do not fit the model. A webhook inspector that
forgets what it captured is not useful.

The path to those platforms is a Postgres driver behind the existing repository
interface — every SQL statement already lives in one file for exactly this reason.
It is on the [roadmap](ROADMAP.md).

## Backups

Everything is in one SQLite file, but copying it while the server is running can
capture a torn state. Use SQLite's own backup, which is consistent under load:

```bash
# Docker
docker exec hookwell sh -c \
  "sqlite3 /data/hookwell.db \".backup '/data/backup.db'\"" \
  && docker cp hookwell:/data/backup.db ./hookwell-$(date +%F).db

# Bare metal
sqlite3 /var/lib/hookwell/hookwell.db ".backup '/backups/hookwell-$(date +%F).db'"
```

Restore by stopping the service, replacing the file (and removing any stale `-wal`
and `-shm` files), then starting again.

Captured payloads routinely contain signing secrets and personal data. Encrypt
backups and apply the same retention discipline you would to a production database
dump.

## Upgrading

```bash
docker compose pull && docker compose up -d
```

The schema is created idempotently at boot and carries a version in `schema_meta`.
Version 1.0.0 is schema version 1; future releases that change the schema will
migrate forward automatically and note it in the [changelog](../CHANGELOG.md). Take
a backup before a major version upgrade regardless.

## Monitoring

- **`GET /api/health`** returns `200` with a JSON body and touches the database, so
  it fails when the store is unreachable. Unauthenticated, for orchestrators.
- **Logs** are one JSON object per line — `ts`, `level`, `msg`, `method`, `path`,
  `status`, `ms`, `reqId` — ready for Loki, CloudWatch, or `jq`. Payloads and
  headers are never logged.

```bash
docker compose logs -f | jq 'select(.level == "error")'
```
