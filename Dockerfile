# syntax=docker/dockerfile:1
#
# Multi-stage build producing a small, non-root runtime image.
#
# better-sqlite3 is a native module: it is compiled in the deps stage against
# the same Node version the runtime uses, then the compiled artefact is copied
# forward. Build toolchains never reach the final image.

# ── Stage 1: dependencies (with a compiler available) ────────────────────────
FROM node:26-bookworm-slim AS deps
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

# ── Stage 2: build ───────────────────────────────────────────────────────────
FROM node:26-bookworm-slim AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ── Stage 3: runtime ─────────────────────────────────────────────────────────
FROM node:26-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    HOOKWELL_DB_PATH=/data/hookwell.db

RUN apt-get update \
  && apt-get install -y --no-install-recommends wget ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system --gid 1001 hookwell \
  && useradd --system --uid 1001 --gid hookwell hookwell \
  && mkdir -p /data \
  && chown -R hookwell:hookwell /data

# `output: "standalone"` emits a self-contained server with only the modules it
# actually imports, which keeps the runtime image far smaller than node_modules.
COPY --from=builder --chown=hookwell:hookwell /app/.next/standalone ./
COPY --from=builder --chown=hookwell:hookwell /app/.next/static ./.next/static
COPY --from=builder --chown=hookwell:hookwell /app/public ./public

USER hookwell
EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]
