#!/usr/bin/env bash
# Test Way-2 chunked video upload against the public dashboard API.
# playUrl is returned on INIT so ML can send it to another app before upload finishes.
#
# Usage:
#   chmod +x scripts/test-video-upload.sh
#   TOKEN=... BASE_URL=https://media.dinesight.ai ./scripts/test-video-upload.sh
#   FILE=/path/to/clip.mp4 TOKEN=... ./scripts/test-video-upload.sh

set -euo pipefail

BASE_URL="${BASE_URL:-}"
TOKEN="${TOKEN:-}"
FILE="${FILE:-/home/server1/Downloads/1789456922829_person-counting_zone_mu0tgf76.mp4}"
PART_SIZE_MB="${PART_SIZE_MB:-10}"
WORK="$(mktemp -d)"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

AUTH=()
if [[ -n "$TOKEN" ]]; then
  AUTH=(-H "Authorization: Bearer $TOKEN")
fi

if [[ -z "$FILE" ]]; then
  FILE="$WORK/dummy.bin"
  dd if=/dev/urandom of="$FILE" bs=1M count=25 status=none
  echo "Created dummy file: $FILE (25MB)"
fi

SIZE="$(wc -c < "$FILE" | tr -d ' ')"
NAME="$(basename "$FILE")"

json_get() {
  python3 -c 'import json,sys; print(json.load(sys.stdin).get(sys.argv[1]) or "")' "$1"
}

abs_url() {
  python3 -c '
import sys
base, url = sys.argv[1].rstrip("/"), sys.argv[2]
if url.startswith("http://") or url.startswith("https://"):
    print(url)
else:
    print(base + (url if url.startswith("/") else "/" + url))
' "$BASE_URL" "$1"
}

echo "1) INIT — no file size (live recording). playUrl is issued here."
INIT_JSON="$(curl -sS "${AUTH[@]}" -H 'Content-Type: application/json' \
  -d "{\"name\":\"self-test\",\"mlJobId\":\"local-test\",\"originalName\":\"$NAME\",\"contentType\":\"video/mp4\"}" \
  "$BASE_URL/api/videos/uploads")"
echo "$INIT_JSON"
ID="$(json_get id <<<"$INIT_JSON")"
PLAY_URL="$(abs_url "$(json_get playUrl <<<"$INIT_JSON")")"
echo "upload id = $ID"
echo "playUrl (from first response) = $PLAY_URL"
echo "ML payload example: {\"mlJobId\":\"local-test\",\"playUrl\":\"$PLAY_URL\",\"size\":null}"
echo "Other app can poll ${PLAY_URL}/meta for status/size (size is 0 until complete)"

echo
echo "1b) HIT playUrl BEFORE upload is done (expect 425 / not ready)"
BEFORE_CODE="$(curl -sS -o /tmp/play-before.json -w '%{http_code}' "$PLAY_URL" || true)"
echo "HTTP $BEFORE_CODE  $(cat /tmp/play-before.json 2>/dev/null || true)"
if [[ "$BEFORE_CODE" != "425" && "$BEFORE_CODE" != "409" ]]; then
  echo "NOTE: expected 425 while uploading; got $BEFORE_CODE"
fi
echo "meta while uploading:"
curl -sS "${PLAY_URL}/meta"
echo

echo
echo "2) SPLIT into ${PART_SIZE_MB}MB parts and UPLOAD"
split -b "${PART_SIZE_MB}m" -d "$FILE" "$WORK/part."
PART_NUM=1
for PART in "$WORK"/part.*; do
  echo "   PUT part $PART_NUM ($(wc -c < "$PART" | tr -d ' ') bytes)"
  curl -sS "${AUTH[@]}" -X PUT \
    -H 'Content-Type: application/octet-stream' \
    --data-binary @"$PART" \
    "$BASE_URL/api/videos/uploads/$ID/parts?partNumber=$PART_NUM"
  echo
  PART_NUM=$((PART_NUM + 1))
done

echo "3) COMPLETE"
COMPLETE="$(curl -sS "${AUTH[@]}" -X POST "$BASE_URL/api/videos/uploads/$ID/complete")"
echo "$COMPLETE"
PLAY_URL_AFTER="$(abs_url "$(json_get playUrl <<<"$COMPLETE")")"
STATUS="$(json_get status <<<"$COMPLETE")"
echo "status=$STATUS"
echo "playUrl after complete = $PLAY_URL_AFTER"

if [[ "$PLAY_URL_AFTER" != "$PLAY_URL" ]]; then
  echo "FAIL: playUrl changed after complete (must stay the same for the other app)"
  exit 1
fi
echo "playUrl unchanged from init — other app can keep the first URL"

echo
echo "4) DOWNLOAD check using the SAME playUrl from init"
OUT="$WORK/downloaded.bin"
curl -sS -o "$OUT" "$PLAY_URL"
GOT="$(wc -c < "$OUT" | tr -d ' ')"
echo "uploaded=$SIZE downloaded=$GOT"
if [[ "$GOT" != "$SIZE" ]]; then
  echo "FAIL: size mismatch"
  exit 1
fi

echo
echo "5) RANGE check (first 1024 bytes) on the same playUrl"
RANGE_LEN="$(curl -sS -D - -o /dev/null -H 'Range: bytes=0-1023' "$PLAY_URL" | tr -d '\r' | awk 'BEGIN{c=0} tolower($1)=="content-length:"{c=$2} END{print c}')"
echo "range content-length=$RANGE_LEN (expect 1024)"

echo
echo "OK. Give this playUrl to the other app (it was known from step 1):"
echo "$PLAY_URL"
