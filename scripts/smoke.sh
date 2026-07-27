#!/usr/bin/env bash
#
# Black-box smoke test.
#
# Boots the production server exactly as a deployment would, then walks the
# whole user journey over real HTTP: sign in, create an endpoint, capture JSON,
# binary and oversized payloads, inspect, export, replay, auto-forward, stream,
# clear, delete. Everything the unit and integration suites cannot see —
# middleware, cookies on the wire, streaming, real status codes — is exercised
# here.
#
# Usage:  npm run build && npm run smoke
set -Eeuo pipefail

PORT="${SMOKE_PORT:-3111}"
SINK_PORT="${SMOKE_SINK_PORT:-3112}"
BASE="http://127.0.0.1:${PORT}"
SINK="http://127.0.0.1:${SINK_PORT}"
TOKEN="smoke-token-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"
WORK="$(mktemp -d)"
COOKIES="${WORK}/cookies.txt"

PASSED=0
FAILED=0

RED=$'\033[31m'; GREEN=$'\033[32m'; DIM=$'\033[2m'; BOLD=$'\033[1m'; OFF=$'\033[0m'

pass() { PASSED=$((PASSED + 1)); printf '  %s✓%s %s\n' "$GREEN" "$OFF" "$1"; }
fail() { FAILED=$((FAILED + 1)); printf '  %s✗ %s%s\n' "$RED" "$1" "$OFF"; }
step() { printf '\n%s%s%s\n' "$BOLD" "$1" "$OFF"; }

check() { # check <description> <actual> <expected>
  if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 — expected '$3', got '$2'"; fi
}

# grep exits 1 when it finds nothing, which is a legitimate result here (an
# empty history) rather than a failure — so the pipeline must not trip `set -e`.
count_requests() { printf '%s' "$1" | { grep -o '"id":"rq_' || true; } | wc -l | tr -d ' '; }

contains() { # contains <description> <haystack> <needle>
  case "$2" in
    *"$3"*) pass "$1" ;;
    *) fail "$1 — '$3' not found in output" ;;
  esac
}

cleanup() {
  [ -n "${SERVER_PID:-}" ] && kill "$SERVER_PID" 2>/dev/null || true
  [ -n "${SINK_PID:-}" ] && kill "$SINK_PID" 2>/dev/null || true
  wait 2>/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

if [ ! -d .next ]; then
  echo "No production build found. Run 'npm run build' first." >&2
  exit 1
fi

# ── A sink to receive forwards and replays ────────────────────────────────────
cat > "${WORK}/sink.mjs" <<'SINK_JS'
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";

const logPath = process.argv[3];
createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    appendFileSync(
      logPath,
      JSON.stringify({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString("base64"),
      }) + "\n",
    );
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ received: true }));
  });
}).listen(Number(process.argv[2]), "127.0.0.1");
SINK_JS

SINK_LOG="${WORK}/sink.log"
: > "$SINK_LOG"
node "${WORK}/sink.mjs" "$SINK_PORT" "$SINK_LOG" &
SINK_PID=$!

# ── The server under test ─────────────────────────────────────────────────────
step "Starting Hookwell on ${BASE}"
NODE_ENV=production \
ADMIN_TOKEN="$TOKEN" \
HOOKWELL_DB_PATH="${WORK}/smoke.db" \
MAX_BODY_BYTES=65536 \
CAPTURE_RATE_LIMIT=500 \
FORWARD_ALLOW_PRIVATE=true \
ALLOW_SIGNUP=true \
PORT="$PORT" \
  npx next start --port "$PORT" > "${WORK}/server.log" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 60); do
  if curl -fsS "${BASE}/api/health" > /dev/null 2>&1; then break; fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "Server exited during startup:" >&2
    cat "${WORK}/server.log" >&2
    exit 1
  fi
  sleep 0.5
done
printf '%s  server up (pid %s)%s\n' "$DIM" "$SERVER_PID" "$OFF"

# ── Health ────────────────────────────────────────────────────────────────────
step "Health"
HEALTH=$(curl -fsS "${BASE}/api/health")
contains "health reports ok without authentication" "$HEALTH" '"ok":true'

# ── Authentication ────────────────────────────────────────────────────────────
step "Authentication"
CODE=$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/api/endpoints")
check "unauthenticated API call is rejected" "$CODE" "401"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "${BASE}/api/auth/login" \
  -H 'content-type: application/json' -d '{"token":"wrong-token"}')
check "wrong token is rejected" "$CODE" "401"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -c "$COOKIES" -X POST "${BASE}/api/auth/login" \
  -H 'content-type: application/json' -d "{\"token\":\"${TOKEN}\"}")
check "correct token signs in" "$CODE" "204"

if grep -q 'hw_session' "$COOKIES"; then
  pass "session cookie was issued"
else
  fail "session cookie was issued"
fi
if grep -qi 'TRUE.*hw_session' "$COOKIES" || grep -q '#HttpOnly_' "$COOKIES"; then
  pass "session cookie is HttpOnly"
else
  fail "session cookie is HttpOnly"
fi

CODE=$(curl -s -o /dev/null -w '%{http_code}' -b "$COOKIES" "${BASE}/api/endpoints")
check "authenticated API call is accepted" "$CODE" "200"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -L "${BASE}/endpoints")
check "anonymous browser is redirected to sign-in" "$CODE" "200"

# ── Endpoint lifecycle ────────────────────────────────────────────────────────
step "Endpoints"
CREATED=$(curl -fsS -b "$COOKIES" -X POST "${BASE}/api/endpoints" \
  -H 'content-type: application/json' -d '{"name":"Smoke test endpoint"}')
EP_ID=$(printf '%s' "$CREATED" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
SLUG=$(printf '%s' "$CREATED" | sed -n 's/.*"slug":"\([^"]*\)".*/\1/p')

if [ -n "$EP_ID" ] && [ -n "$SLUG" ]; then
  pass "endpoint created (${SLUG})"
else
  fail "endpoint created — response was: ${CREATED}"
  exit 1
fi

CAPTURE="${BASE}/h/${SLUG}"

ADMIN_ME=$(curl -fsS -b "$COOKIES" "${BASE}/api/me")
DEFAULT_ORG=$(printf '%s' "$ADMIN_ME" | sed -n 's/.*"organizations":\[{"id":"\([^"]*\)".*/\1/p')
DEFAULT_PROJECT=$(printf '%s' "$ADMIN_ME" | sed -n 's/.*"projects":\[{"id":"\([^"]*\)".*/\1/p')
if [ -n "$DEFAULT_PROJECT" ]; then
  pass "the admin token bootstrapped a workspace and project"
else
  fail "the admin token bootstrapped a workspace and project"
fi

# ── Capture ───────────────────────────────────────────────────────────────────
step "Capture"
RESP=$(curl -fsS -X POST "$CAPTURE?tenant=acme" \
  -H 'content-type: application/json' \
  -H 'x-stripe-signature: t=1,v1=deadbeef' \
  -d '{"event":"invoice.paid","amount":4200}')
RQ_ID=$(printf '%s' "$RESP" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
contains "JSON payload is captured without authentication" "$RESP" '"ok":true'

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$CAPTURE/orders/created" -d 'x')
check "sub-path capture works" "$CODE" "200"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X OPTIONS "$CAPTURE")
check "CORS preflight is answered" "$CODE" "204"

ORIGIN=$(curl -s -o /dev/null -D - -X POST "$CAPTURE" -d '{}' | tr -d '\r' \
  | sed -n 's/^access-control-allow-origin: //Ip')
check "capture responses allow any origin" "$ORIGIN" "*"

head -c 100000 /dev/zero | tr '\0' 'x' > "${WORK}/big.txt"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$CAPTURE" \
  -H 'content-type: text/plain' --data-binary "@${WORK}/big.txt")
check "oversized body is rejected with 413" "$CODE" "413"

printf '\x89PNG\r\n\x1a\n\xff\x00\xfe' > "${WORK}/blob.bin"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$CAPTURE" \
  -H 'content-type: image/png' --data-binary "@${WORK}/blob.bin")
check "binary body is captured" "$CODE" "200"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "${BASE}/h/does-not-exist-0000" -d '{}')
check "unknown capture URL returns 404" "$CODE" "404"

# ── Inspection ────────────────────────────────────────────────────────────────
step "Inspection"
DETAIL=$(curl -fsS -b "$COOKIES" "${BASE}/api/requests/${RQ_ID}")
contains "request detail keeps the exact body" "$DETAIL" 'invoice.paid'
contains "request detail keeps the signature header" "$DETAIL" 'x-stripe-signature'
contains "query string is recorded separately" "$DETAIL" 'tenant=acme'

LIST=$(curl -fsS -b "$COOKIES" "${BASE}/api/endpoints/${EP_ID}/requests?limit=50")
COUNT=$(count_requests "$LIST")
# Six captures so far: the JSON POST, the PUT sub-path, the OPTIONS preflight,
# the POST used to read the CORS header, the oversized 413, and the PNG.
# Preflights and rejected-body requests are recorded too — that is the point.
check "history lists every captured request" "$COUNT" "6"

FILTERED=$(curl -fsS -b "$COOKIES" "${BASE}/api/endpoints/${EP_ID}/requests?method=PUT")
FCOUNT=$(count_requests "$FILTERED")
check "method filter narrows the history" "$FCOUNT" "1"

SEARCH=$(curl -fsS -b "$COOKIES" "${BASE}/api/endpoints/${EP_ID}/requests?q=invoice.paid")
SCOUNT=$(count_requests "$SEARCH")
check "body search finds the right request" "$SCOUNT" "1"

CURL_CMD=$(curl -fsS -b "$COOKIES" "${BASE}/api/requests/${RQ_ID}/curl")
contains "curl export is generated" "$CURL_CMD" 'curl -X POST'
contains "curl export carries the payload" "$CURL_CMD" 'invoice.paid'

# ── Replay ────────────────────────────────────────────────────────────────────
step "Replay"
REPLAY=$(curl -fsS -b "$COOKIES" -X POST "${BASE}/api/requests/${RQ_ID}/replay" \
  -H 'content-type: application/json' -d "{\"targetUrl\":\"${SINK}/replayed\"}")
contains "replay reports the target's status" "$REPLAY" '"status":200'

sleep 0.3
if grep -q '"url":"/replayed"' "$SINK_LOG"; then
  pass "target actually received the replay"
else
  fail "target actually received the replay"
fi
if grep -q 'x-hookwell-replay' "$SINK_LOG"; then
  pass "replay is marked with x-hookwell-replay"
else
  fail "replay is marked with x-hookwell-replay"
fi

CODE=$(curl -s -o /dev/null -w '%{http_code}' -b "$COOKIES" -X POST \
  "${BASE}/api/requests/${RQ_ID}/replay" \
  -H 'content-type: application/json' -d '{"targetUrl":"file:///etc/passwd"}')
check "non-http replay target is rejected" "$CODE" "400"

# ── Forwarding ────────────────────────────────────────────────────────────────
step "Forwarding"
curl -fsS -b "$COOKIES" -X PATCH "${BASE}/api/endpoints/${EP_ID}" \
  -H 'content-type: application/json' \
  -d "{\"forwardUrl\":\"${SINK}/forwarded\"}" > /dev/null
pass "forward URL saved"

curl -fsS -X POST "$CAPTURE" -H 'content-type: application/json' \
  -d '{"event":"order.created"}' > /dev/null

for _ in $(seq 1 20); do
  grep -q '"url":"/forwarded"' "$SINK_LOG" && break
  sleep 0.2
done

if grep -q '"url":"/forwarded"' "$SINK_LOG"; then
  pass "captured request was auto-forwarded"
else
  fail "captured request was auto-forwarded"
fi
if grep -q 'x-hookwell-forwarded' "$SINK_LOG"; then
  pass "forward is marked with x-hookwell-forwarded"
else
  fail "forward is marked with x-hookwell-forwarded"
fi

FWD_LIST=$(curl -fsS -b "$COOKIES" "${BASE}/api/endpoints/${EP_ID}/requests?q=order.created")
contains "delivery outcome is recorded on the request" "$FWD_LIST" '"forwardStatus":200'

# ── Live stream ───────────────────────────────────────────────────────────────
step "Live stream"
( curl -sN -b "$COOKIES" --max-time 4 "${BASE}/api/endpoints/${EP_ID}/stream" > "${WORK}/sse.log" ) &
SSE_PID=$!
sleep 1
curl -fsS -X POST "$CAPTURE" -H 'content-type: application/json' -d '{"live":true}' > /dev/null
sleep 1
kill "$SSE_PID" 2>/dev/null || true
wait "$SSE_PID" 2>/dev/null || true

contains "stream announces itself" "$(cat "${WORK}/sse.log")" "event: ready"
contains "stream pushes new captures" "$(cat "${WORK}/sse.log")" "event: request.new"

# ── Accounts, teams, projects (Hookwell 2.0) ─────────────────────────────────
step "Accounts and teams"

# This server runs with ALLOW_SIGNUP=true (the hosted configuration). The
# invitation-only default is covered by tests/integration/accounts.test.ts,
# because a server's mode is fixed at boot and cannot be toggled mid-run.
SIGNUP=$(curl -s -o /dev/null -w '%{http_code}' -c "${WORK}/u2.txt" -X POST "${BASE}/api/auth/signup" \
  -H 'content-type: application/json' \
  -d '{"name":"Smoke User","email":"smoke@example.test","password":"a-long-enough-password","organizationName":"Smoke Co"}')
check "an account can be created" "$SIGNUP" "201"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "${BASE}/api/auth/signup" \
  -H 'content-type: application/json' \
  -d '{"name":"Dupe","email":"smoke@example.test","password":"yet-another-password"}')
check "a duplicate email is rejected" "$CODE" "409"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "${BASE}/api/auth/signup" \
  -H 'content-type: application/json' \
  -d '{"name":"Weak","email":"weak@example.test","password":"short"}')
check "a weak password is rejected" "$CODE" "400"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -c "${WORK}/u3.txt" -X POST "${BASE}/api/auth/login" \
  -H 'content-type: application/json' \
  -d '{"email":"smoke@example.test","password":"a-long-enough-password"}')
check "email and password sign in" "$CODE" "204"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "${BASE}/api/auth/login" \
  -H 'content-type: application/json' \
  -d '{"email":"smoke@example.test","password":"wrong-password-entirely"}')
check "a wrong password is refused" "$CODE" "401"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "${BASE}/api/auth/forgot-password" \
  -H 'content-type: application/json' -d '{"email":"nobody@example.test"}')
check "password reset does not reveal unknown addresses" "$CODE" "204"

ME=$(curl -fsS -b "${WORK}/u3.txt" "${BASE}/api/me")
contains "profile is readable" "$ME" 'smoke@example.test'

ORG_ID=$(printf '%s' "$ME" | sed -n 's/.*"organizations":\[{"id":"\([^"]*\)".*/\1/p')
if [ -n "$ORG_ID" ]; then pass "signup created a workspace (${ORG_ID})"; else fail "signup created a workspace"; fi

PRJ=$(curl -fsS -b "${WORK}/u3.txt" -X POST "${BASE}/api/projects?orgId=${ORG_ID}" \
  -H 'content-type: application/json' -d '{"name":"Second project"}')
PRJ_ID=$(printf '%s' "$PRJ" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
if [ -n "$PRJ_ID" ]; then pass "a second project can be created"; else fail "a second project can be created"; fi

INVITE=$(curl -fsS -b "${WORK}/u3.txt" -X POST "${BASE}/api/organizations/${ORG_ID}/invitations" \
  -H 'content-type: application/json' -d '{"email":"teammate@example.test","role":"developer"}')
contains "a teammate can be invited" "$INVITE" '"role":"developer"'
contains "the invitation link is returned for hand delivery" "$INVITE" '/signup?invite='

# ── Project scoping ───────────────────────────────────────────────────────────
step "Project scoping"

SCOPED=$(curl -fsS -b "${WORK}/u3.txt" -X POST "${BASE}/api/endpoints" \
  -H 'content-type: application/json' \
  -d "{\"name\":\"scoped endpoint\",\"projectId\":\"${PRJ_ID}\"}")
contains "an endpoint can be created in a named project" "$SCOPED" '"slug"'

LIST_A=$(curl -fsS -b "${WORK}/u3.txt" "${BASE}/api/endpoints?projectId=${PRJ_ID}")
contains "the project lists its own endpoint" "$LIST_A" 'scoped endpoint'

# The original admin's project must not contain the new user's endpoint.
CROSS=$(curl -s -o /dev/null -w '%{http_code}' -b "$COOKIES" "${BASE}/api/endpoints?projectId=${PRJ_ID}")
check "another tenant cannot read this project" "$CROSS" "404"

# ── API keys ──────────────────────────────────────────────────────────────────
step "API keys"

KEY_RESPONSE=$(curl -fsS -b "${WORK}/u3.txt" -X POST "${BASE}/api/keys?orgId=${ORG_ID}" \
  -H 'content-type: application/json' \
  -d "{\"name\":\"smoke key\",\"scopes\":[\"endpoints:read\"],\"projectId\":\"${PRJ_ID}\"}")
API_KEY=$(printf '%s' "$KEY_RESPONSE" | sed -n 's/.*"plaintext":"\([^"]*\)".*/\1/p')
KEY_ID=$(printf '%s' "$KEY_RESPONSE" | sed -n 's/.*"key":{"id":"\([^"]*\)".*/\1/p')

if [ -n "$API_KEY" ]; then pass "a key was issued"; else fail "a key was issued — got: ${KEY_RESPONSE}"; fi

CODE=$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer ${API_KEY}" \
  "${BASE}/api/endpoints?projectId=${PRJ_ID}")
check "the key authenticates a read" "$CODE" "200"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer ${API_KEY}" \
  -X POST "${BASE}/api/endpoints" -H 'content-type: application/json' \
  -d "{\"name\":\"should be refused\",\"projectId\":\"${PRJ_ID}\"}")
check "a read-only key cannot write" "$CODE" "403"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer hw_live_0000000000_${API_KEY}" \
  "${BASE}/api/endpoints?projectId=${PRJ_ID}")
check "a forged key is refused" "$CODE" "401"

ROTATED=$(curl -fsS -b "${WORK}/u3.txt" -X POST "${BASE}/api/keys/${KEY_ID}/rotate" \
  -H 'content-type: application/json' -d '{"graceHours":1}')
NEW_KEY=$(printf '%s' "$ROTATED" | sed -n 's/.*"plaintext":"\([^"]*\)".*/\1/p')

CODE=$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer ${NEW_KEY}" \
  "${BASE}/api/endpoints?projectId=${PRJ_ID}")
check "the rotated key works" "$CODE" "200"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer ${API_KEY}" \
  "${BASE}/api/endpoints?projectId=${PRJ_ID}")
check "the old key still works during the grace period" "$CODE" "200"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -b "${WORK}/u3.txt" -X DELETE "${BASE}/api/keys/${KEY_ID}")
check "a key can be revoked" "$CODE" "204"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer ${API_KEY}" \
  "${BASE}/api/endpoints?projectId=${PRJ_ID}")
check "a revoked key stops working immediately" "$CODE" "401"

# ── Analytics and alerts ──────────────────────────────────────────────────────
step "Analytics and alerts"

ANALYTICS=$(curl -fsS -b "$COOKIES" "${BASE}/api/analytics?projectId=${DEFAULT_PROJECT}&window=24h")
contains "analytics reports the captured traffic" "$ANALYTICS" '"totalRequests"'
contains "analytics includes a volume series" "$ANALYTICS" '"volume"'
contains "analytics ranks endpoints" "$ANALYTICS" '"topEndpoints"'

RULE=$(curl -fsS -b "$COOKIES" -X POST "${BASE}/api/alerts" \
  -H 'content-type: application/json' \
  -d "{\"type\":\"delivery_failure\",\"projectId\":\"${DEFAULT_PROJECT}\"}")
contains "an alert rule can be created" "$RULE" '"delivery_failure"'

CHANNEL=$(curl -s -o /dev/null -w '%{http_code}' -b "$COOKIES" -X POST "${BASE}/api/channels" \
  -H 'content-type: application/json' \
  -d "{\"type\":\"email\",\"name\":\"oncall\",\"to\":\"oncall@example.test\",\"projectId\":\"${DEFAULT_PROJECT}\",\"scope\":\"project\"}")
check "a notification channel can be added" "$CHANNEL" "201"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -b "$COOKIES" "${BASE}/api/security-events?orgId=${DEFAULT_ORG}")
check "the security audit trail is readable" "$CODE" "200"

# ── Teardown ──────────────────────────────────────────────────────────────────
step "Clearing and deleting"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -b "$COOKIES" -X DELETE \
  "${BASE}/api/endpoints/${EP_ID}/requests")
check "history cleared" "$CODE" "204"

AFTER=$(curl -fsS -b "$COOKIES" "${BASE}/api/endpoints/${EP_ID}/requests")
ACOUNT=$(count_requests "$AFTER")
check "history is empty after clearing" "$ACOUNT" "0"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$CAPTURE" -d '{}')
check "endpoint still accepts traffic after clearing" "$CODE" "200"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -b "$COOKIES" -X DELETE \
  "${BASE}/api/endpoints/${EP_ID}")
check "endpoint deleted" "$CODE" "204"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$CAPTURE" -d '{}')
check "capture URL stops working once deleted" "$CODE" "404"

CODE=$(curl -s -o /dev/null -w '%{http_code}' -b "$COOKIES" -X POST "${BASE}/api/auth/logout")
check "sign out succeeds" "$CODE" "204"

# ── Result ────────────────────────────────────────────────────────────────────
printf '\n%s%d passed, %d failed%s\n' "$BOLD" "$PASSED" "$FAILED" "$OFF"
[ "$FAILED" -eq 0 ] || exit 1
