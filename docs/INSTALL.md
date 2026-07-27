# Installation

Hookwell needs Node ≥ 20 (or Docker) and a writable directory for its database.
Nothing else — no Postgres, no Redis, no message broker.

## Docker Compose

The shortest path, and the one the project supports best.

```bash
mkdir hookwell && cd hookwell
curl -O https://raw.githubusercontent.com/hookwell/hookwell/main/docker-compose.yml
echo "ADMIN_TOKEN=$(openssl rand -hex 24)" > .env
docker compose up -d
```

Open <http://localhost:3000> and sign in with the token from `.env`.

Captured data lives in the `hookwell-data` Docker volume. The compose file already
enables a read-only root filesystem, drops all capabilities, sets
`no-new-privileges`, and configures a healthcheck.

```bash
docker compose logs -f      # follow logs
docker compose pull && docker compose up -d   # upgrade
docker compose down         # stop (the volume survives)
```

## Docker without Compose

```bash
docker volume create hookwell-data

docker run -d --name hookwell \
  -p 3000:3000 \
  -v hookwell-data:/data \
  -e ADMIN_TOKEN="$(openssl rand -hex 24)" \
  --restart unless-stopped \
  ghcr.io/hookwell/hookwell:1.0.0
```

Images are published for `linux/amd64` and `linux/arm64`.

## From source

```bash
git clone https://github.com/hookwell/hookwell.git
cd hookwell
npm ci
npm run build
ADMIN_TOKEN="$(openssl rand -hex 24)" npm start
```

`npm ci` compiles `better-sqlite3`, so a C++ toolchain must be present:

| Platform        | Prerequisite                                               |
| --------------- | ---------------------------------------------------------- |
| Debian / Ubuntu | `sudo apt-get install -y python3 make g++`                 |
| Fedora / RHEL   | `sudo dnf install -y python3 make gcc-c++`                 |
| macOS           | `xcode-select --install`                                   |
| Alpine          | `apk add python3 make g++`                                 |
| Windows         | WSL2 recommended; otherwise `npm i -g windows-build-tools` |

Prebuilt binaries exist for common platforms, so compilation is often skipped
entirely.

## Running as a systemd service

```ini
# /etc/systemd/system/hookwell.service
[Unit]
Description=Hookwell webhook inspector
After=network.target

[Service]
Type=simple
User=hookwell
WorkingDirectory=/opt/hookwell
Environment=NODE_ENV=production
Environment=PORT=3000
Environment=HOOKWELL_DB_PATH=/var/lib/hookwell/hookwell.db
EnvironmentFile=/etc/hookwell/hookwell.env
ExecStart=/usr/bin/node /opt/hookwell/.next/standalone/server.js
Restart=on-failure
RestartSec=5

# The process only ever writes to its database directory.
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/hookwell

[Install]
WantedBy=multi-user.target
```

Put `ADMIN_TOKEN=…` in `/etc/hookwell/hookwell.env` with mode `0600`. The standalone
build also needs `.next/static` and `public/` copied alongside `server.js`; see the
`runner` stage of the `Dockerfile` for the exact layout.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now hookwell
```

## Verifying the installation

```bash
curl -fsS http://localhost:3000/api/health
# {"ok":true,"version":"1.0.0","schemaVersion":1,"uptimeSec":12}
```

Then sign in, create an endpoint, and send it a request — if it appears in the feed
without you refreshing, everything works.

## Troubleshooting

**"Refusing to start: ADMIN_TOKEN must be a strong, non-default value."**
Working as intended. Generate one with `openssl rand -hex 24`. This check applies
only when `NODE_ENV=production`.

**`SQLITE_CANTOPEN` on startup.** The database directory is not writable by the
running user. In Docker, confirm the volume is mounted at `/data`; the container
runs as uid 1001.

**`better-sqlite3` fails to build.** Install the toolchain above, or use the Docker
image, which ships it precompiled.

**The live feed shows "Offline".** Something between you and Hookwell is buffering
the event stream. See the reverse-proxy notes in
[DEPLOYMENT.md](DEPLOYMENT.md#server-sent-events-through-a-proxy) — nginx in
particular needs `proxy_buffering off`.

**Captured requests stop appearing.** You may be hitting `CAPTURE_RATE_LIMIT`
(120/minute per endpoint by default). Rate-limited senders receive `429`.
