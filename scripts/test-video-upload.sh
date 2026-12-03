#!/usr/bin/env bash
# Test Way-2 chunked video upload against the public dashboard API.
# Usage:
#   chmod +x scripts/test-video-upload.sh
#   BASE_URL=http://127.0.0.1 scripts/test-video-upload.sh
#   BASE_URL=http://127.0.0.1 FILE=/path/to/clip.mp4 scripts/test-video-upload.sh
# After ML_API_TOKEN is set:
#   TOKEN=yourtoken BASE_URL=https://your-host scripts/test-video-upload.sh

set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1}"
TOKEN="${TOKEN:-}"
FILE="${FILE:-}"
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
  # 25MB dummy is enough to prove multipart (3 parts at 10MB).
  dd if=/dev/urandom of="$FILE" bs=1M count=25 status=none
  echo "Created dummy file: $FILE (25MB)"
fi

SIZE="$(wc -c < "$FILE" | tr -d ' ')"
NAME="$(basename "$FILE")"

echo "1) INIT"
INIT_JSON="$(curl -sS "${AUTH[@]}" -H 'Content-Type: application/json' \
  -d "{\"name\":\"self-test\",\"mlJobId\":\"local-test\",\"originalName\":\"$NAME\",\"contentType\":\"video/mp4\",\"size\":$SIZE}" \
  "$BASE_URL/api/videos/uploads")"
echo "$INIT_JSON"
ID="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])' <<<"$INIT_JSON")"
echo "upload id = $ID"

echo "2) SPLIT into ${PART_SIZE_MB}MB parts"
split -b "${PART_SIZE_MB}m" -d "$FILE" "$WORK/part."
PART_NUM=1
for PART in "$WORK"/part.*; do
  echo "   PUT part $PART_NUM ($(wc -c < "$PART") bytes)"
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

PLAY_URL="$(python3 -c 'import json,sys; print(json.load(sys.stdin).get("playUrl") or "")' <<<"$COMPLETE")"
STATUS="$(python3 -c 'import json,sys; print(json.load(sys.stdin).get("status") or "")' <<<"$COMPLETE")"
echo "status=$STATUS playUrl=$PLAY_URL"

echo "4) DOWNLOAD check"
OUT="$WORK/downloaded.bin"
curl -sS -o "$OUT" "$BASE_URL$PLAY_URL"
GOT="$(wc -c < "$OUT" | tr -d ' ')"
echo "uploaded=$SIZE downloaded=$GOT"
if [[ "$GOT" != "$SIZE" ]]; then
  echo "FAIL: size mismatch"
  exit 1
fi

echo "5) RANGE check (first 1024 bytes)"
RANGE_LEN="$(curl -sS -D - -o /dev/null -H 'Range: bytes=0-1023' "$BASE_URL$PLAY_URL" | tr -d '\r' | awk 'BEGIN{c=0} tolower($1)=="content-length:"{c=$2} END{print c}')"
echo "range content-length=$RANGE_LEN (expect 1024)"

echo
echo "OK. Open the dashboard and play the video, or:"
echo "  curl -I $BASE_URL$PLAY_URL"
echo "  GET $BASE_URL/api/videos"
echo "  GET $BASE_URL/api/videos/$ID"
