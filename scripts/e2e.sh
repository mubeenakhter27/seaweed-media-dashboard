#!/usr/bin/env bash
# Build and start an isolated test stack (Caddy + 2 backend replicas + Mongo + SeaweedFS),
# run the end-to-end tests against it, then tear it down.
#
#   ./scripts/e2e.sh           # run and clean up
#   KEEP=1 ./scripts/e2e.sh    # leave the stack running afterwards (http://localhost:18080)
#
# Uses project name "seaweed-e2e" and ports 18080/18333, so it never touches a real deployment.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export BACKEND_REPLICAS=2
COMPOSE=(docker compose -p seaweed-e2e -f docker-compose.yml -f docker-compose.test.yml)
WORK="$(mktemp -d)"

cleanup() {
  status=$?
  if [[ $status -ne 0 ]]; then
    echo "---- backend logs (last 80 lines) ----"
    "${COMPOSE[@]}" logs --tail 80 backend || true
  fi
  if [[ "${KEEP:-}" != "1" ]]; then
    "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK"
  exit $status
}
trap cleanup EXIT

echo "==> Building and starting test stack"
"${COMPOSE[@]}" up -d --build --wait --wait-timeout 300

echo "==> Generating a sample MP4 with the backend image's ffmpeg"
docker run --rm --entrypoint ffmpeg -v "$WORK:/out" seaweed-e2e-backend \
  -hide_banner -loglevel error -f lavfi -i testsrc=duration=3:size=320x240:rate=10 \
  -pix_fmt yuv420p -movflags +faststart /out/sample.mp4

if [[ ! -d backend/node_modules ]]; then
  (cd backend && npm ci)
fi

echo "==> Running end-to-end tests"
BASE_URL=http://localhost:18080 \
S3_TEST_ENDPOINT=http://localhost:18333 \
SAMPLE_MP4="$WORK/sample.mp4" \
E2E_COMPOSE="${COMPOSE[*]}" \
  node --test --test-concurrency=1 backend/test/e2e.test.mjs

echo "==> Restore drill: drop a collection, restore the latest backup, compare counts"
MONGO=("${COMPOSE[@]}" exec -T mongo mongosh --quiet seaweed-e2e --eval)
# Fresh backup first, so it holds everything the tests created.
JAR="$WORK/cookies"
curl -fsS -c "$JAR" -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"e2e-password"}' http://localhost:18080/api/auth/login >/dev/null
curl -fsS -b "$JAR" -X POST http://localhost:18080/api/admin/jobs/backup/run | grep -q '"ran":true'
before_videos="$("${MONGO[@]}" 'db.videorecords.countDocuments()')"
before_images="$("${MONGO[@]}" 'db.imagerecords.countDocuments()')"
"${MONGO[@]}" 'db.videorecords.drop(); db.imagerecords.drop()' >/dev/null
YES=1 COMPOSE_ARGS="-p seaweed-e2e -f docker-compose.yml -f docker-compose.test.yml" \
  ./scripts/restore-mongo.sh latest
after_videos="$("${MONGO[@]}" 'db.videorecords.countDocuments()')"
after_images="$("${MONGO[@]}" 'db.imagerecords.countDocuments()')"
echo "videos: before=$before_videos after=$after_videos  images: before=$before_images after=$after_images"
if [[ "$before_videos" != "$after_videos" || "$before_images" != "$after_images" ]]; then
  echo "Restore drill FAILED" >&2
  exit 1
fi
echo "==> All end-to-end checks passed"
