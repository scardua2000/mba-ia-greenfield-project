#!/usr/bin/env bash
# Manual check of the 10 GB ceiling: uploads a 10,000,000,000-byte file in
# 150 parts straight to storage through presigned URLs, completes the upload
# and polls the status. It is not part of `npm test`.
#
# Run on the host, with the Compose stack up and the video-worker service
# running (docker compose up -d video-worker, from nestjs-project/).
#
#   USER_EMAIL=user@example.com USER_PASSWORD=password123 ./scripts/upload-10gb.sh
#
# Needs: bash, curl, dd (GNU, for iflag=skip_bytes), docker. The user must be
# registered and have confirmed the email address.
#
# Environment (all optional but the credentials):
#   API_URL           default http://localhost:3000
#   USER_EMAIL        required
#   USER_PASSWORD     required
#   SIZE_BYTES        default 10000000000
#   POLL_TIMEOUT      seconds to wait for ready or error, default 900
#   KEEP_FILE         set to 1 to keep the generated file
set -euo pipefail

API_URL="${API_URL:-http://localhost:3000}"
SIZE_BYTES="${SIZE_BYTES:-10000000000}"
POLL_TIMEOUT="${POLL_TIMEOUT:-900}"
: "${USER_EMAIL:?set USER_EMAIL to a confirmed test user}"
: "${USER_PASSWORD:?set USER_PASSWORD}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
FILE="$WORK/upload-source.mp4"
HEALTH_LOG="$WORK/health.log"
HEALTH_PID=""

cleanup() {
  [ -n "$HEALTH_PID" ] && kill "$HEALTH_PID" 2>/dev/null || true
  if [ "${KEEP_FILE:-0}" = "1" ]; then
    echo "Kept $FILE"
  else
    rm -rf "$WORK"
  fi
}
trap cleanup EXIT

json_get() {
  # json_get <key> reads a flat string or number field from the JSON on stdin
  sed -n "s/.*\"$1\":\"\{0,1\}\([^\",}]*\)\"\{0,1\}.*/\1/p" | head -n 1
}

api_memory() {
  local container
  container="$(docker compose --project-directory "$ROOT/nestjs-project" ps -q nestjs-api 2>/dev/null || true)"
  if [ -z "$container" ]; then
    echo "nestjs-api container not found"
    return
  fi
  docker stats --no-stream --format '{{.Name}}: memory {{.MemUsage}} ({{.MemPerc}}), cpu {{.CPUPerc}}' "$container"
}

echo "== Preparing a ${SIZE_BYTES}-byte file (sparse) at $FILE"
dd if=/dev/zero of="$FILE" bs=1 count=0 seek="$SIZE_BYTES" 2>/dev/null
ACTUAL_SIZE="$(wc -c < "$FILE" | tr -d ' ')"
[ "$ACTUAL_SIZE" = "$SIZE_BYTES" ] || { echo "file is $ACTUAL_SIZE bytes, expected $SIZE_BYTES"; exit 1; }

echo "== Login as $USER_EMAIL"
LOGIN="$(curl -sS -X POST "$API_URL/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$USER_EMAIL\",\"password\":\"$USER_PASSWORD\"}")"
TOKEN="$(printf '%s' "$LOGIN" | json_get access_token)"
[ -n "$TOKEN" ] || { echo "login failed: $LOGIN"; exit 1; }

echo "== Memory of the API container before"
BEFORE="$(api_memory)"
echo "$BEFORE"

echo "== Handshake"
START="$(curl -sS -X POST "$API_URL/videos" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"fileName\":\"upload-10gb.mp4\",\"sizeBytes\":$SIZE_BYTES,\"contentType\":\"video/mp4\"}")"
PUBLIC_ID="$(printf '%s' "$START" | json_get publicId)"
PART_SIZE="$(printf '%s' "$START" | json_get partSizeBytes)"
TOTAL_PARTS="$(printf '%s' "$START" | json_get totalParts)"
[ -n "$PUBLIC_ID" ] && [ -n "$PART_SIZE" ] && [ -n "$TOTAL_PARTS" ] || { echo "handshake failed: $START"; exit 1; }
echo "publicId=$PUBLIC_ID partSizeBytes=$PART_SIZE totalParts=$TOTAL_PARTS"

# Probe GET / every 2 s while the bytes flow, to show the API stays responsive.
(
  while true; do
    printf '%s %s\n' "$(date +%s)" "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$API_URL/" || echo 000)" >> "$HEALTH_LOG"
    sleep 2
  done
) &
HEALTH_PID=$!

echo "== Uploading $TOTAL_PARTS parts"
UPLOAD_STARTED="$(date +%s)"
PARTS_JSON=""
for ((n = 1; n <= TOTAL_PARTS; n++)); do
  SIGNED="$(curl -sS "$API_URL/videos/$PUBLIC_ID/upload/parts/$n" -H "Authorization: Bearer $TOKEN")"
  URL="$(printf '%s' "$SIGNED" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p' | sed 's/\\u0026/\&/g')"
  [ -n "$URL" ] || { echo "no URL for part $n: $SIGNED"; exit 1; }

  OFFSET=$(( (n - 1) * PART_SIZE ))
  LENGTH=$(( SIZE_BYTES - OFFSET ))
  [ "$LENGTH" -gt "$PART_SIZE" ] && LENGTH="$PART_SIZE"

  # The part goes through a file, not stdin: `curl -T -` sends chunked
  # encoding and storage answers 411 MissingContentLength.
  HEADERS="$WORK/part-$n.headers"
  PART_FILE="$WORK/part.bin"
  dd if="$FILE" of="$PART_FILE" bs=1048576 iflag=skip_bytes,count_bytes skip="$OFFSET" count="$LENGTH" 2>/dev/null
  PUT_CODE="$(curl -sS -X PUT -T "$PART_FILE" -D "$HEADERS" -o "$WORK/part.response" -w '%{http_code}' "$URL")"
  rm -f "$PART_FILE"
  [ "$PUT_CODE" = "200" ] || { echo "part $n answered $PUT_CODE: $(cat "$WORK/part.response")"; exit 1; }
  ETAG="$(sed -n 's/^[Ee][Tt]ag: *\(.*\)\r\{0,1\}$/\1/p' "$HEADERS" | tr -d '\r')"
  [ -n "$ETAG" ] || { echo "no ETag for part $n"; cat "$HEADERS"; exit 1; }
  ESCAPED="${ETAG//\"/\\\"}"
  PARTS_JSON="${PARTS_JSON:+$PARTS_JSON,}{\"partNumber\":$n,\"eTag\":\"$ESCAPED\"}"
  printf '\rpart %d/%d' "$n" "$TOTAL_PARTS"
done
echo
UPLOAD_ELAPSED=$(( $(date +%s) - UPLOAD_STARTED ))

echo "== Memory of the API container after the upload"
AFTER="$(api_memory)"
echo "$AFTER"

echo "== Completing"
COMPLETE_STARTED="$(date +%s)"
CODE="$(curl -sS -o "$WORK/complete.json" -w '%{http_code}' -X POST "$API_URL/videos/$PUBLIC_ID/upload/complete" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"parts\":[$PARTS_JSON]}")"
COMPLETE_ELAPSED=$(( $(date +%s) - COMPLETE_STARTED ))
echo "complete answered $CODE in ${COMPLETE_ELAPSED}s: $(cat "$WORK/complete.json")"
[ "$CODE" = "202" ] || [ "$CODE" = "200" ] || exit 1

echo "== Polling status (up to ${POLL_TIMEOUT}s)"
POLL_STARTED="$(date +%s)"
STATUS=""
FAILURE=""
while [ $(( $(date +%s) - POLL_STARTED )) -lt "$POLL_TIMEOUT" ]; do
  DETAILS="$(curl -sS "$API_URL/videos/$PUBLIC_ID" -H "Authorization: Bearer $TOKEN")"
  STATUS="$(printf '%s' "$DETAILS" | json_get status)"
  FAILURE="$(printf '%s' "$DETAILS" | json_get failureReason)"
  if [ "$STATUS" = "ready" ] || [ "$STATUS" = "error" ]; then
    break
  fi
  sleep 3
done
PROCESS_ELAPSED=$(( $(date +%s) - POLL_STARTED ))

kill "$HEALTH_PID" 2>/dev/null || true
HEALTH_PID=""
HEALTH_TOTAL="$(wc -l < "$HEALTH_LOG" | tr -d ' ')"
HEALTH_OK="$(grep -c ' 200$' "$HEALTH_LOG" || true)"

echo
echo "== Result"
echo "final status:         ${STATUS:-unknown}${FAILURE:+ (failureReason=$FAILURE)}"
echo "bytes uploaded:       $SIZE_BYTES in $TOTAL_PARTS parts"
echo "upload elapsed:       ${UPLOAD_ELAPSED}s"
echo "complete elapsed:     ${COMPLETE_ELAPSED}s"
echo "processing elapsed:   ${PROCESS_ELAPSED}s"
echo "GET / during run:     $HEALTH_OK of $HEALTH_TOTAL answered 200"
echo "API memory before:    $BEFORE"
echo "API memory after:     $AFTER"

if [ "$STATUS" != "ready" ] && [ "$STATUS" != "error" ]; then
  echo "the video did not reach ready or error within ${POLL_TIMEOUT}s (is the video-worker service running?)"
  exit 1
fi
[ "$HEALTH_OK" = "$HEALTH_TOTAL" ] || { echo "the API missed health probes during the upload"; exit 1; }
