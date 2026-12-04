#!/usr/bin/env bash
# Restore MongoDB from a backup stored in SeaweedFS by the nightly backup job.
#
#   ./scripts/restore-mongo.sh list              # show available backups
#   ./scripts/restore-mongo.sh latest            # restore the newest backup
#   ./scripts/restore-mongo.sh <key>             # restore a specific backup key
#
# WARNING: restore uses --drop, so collections in the backup REPLACE the current ones.
# Extra args go to docker compose, e.g. COMPOSE_ARGS="-p seaweed-e2e -f docker-compose.yml -f docker-compose.test.yml"
set -euo pipefail

cd "$(dirname "$0")/.."
TARGET="${1:-}"
if [[ -z "$TARGET" ]]; then
  sed -n '2,9p' "$0"
  exit 2
fi
# shellcheck disable=SC2206
COMPOSE=(docker compose ${COMPOSE_ARGS:-})

if [[ ! "$TARGET" =~ ^[A-Za-z0-9._/:-]+$ ]]; then
  echo "Invalid backup key: $TARGET" >&2
  exit 2
fi

if [[ "$TARGET" == "list" ]]; then
  "${COMPOSE[@]}" exec -T backend node dist/cli/backup-get.js list
  exit 0
fi

if [[ "${YES:-}" != "1" ]]; then
  read -r -p "Restore '$TARGET' and REPLACE current MongoDB data? Type 'restore' to continue: " answer
  [[ "$answer" == "restore" ]] || { echo "Aborted."; exit 1; }
fi

"${COMPOSE[@]}" exec -T backend sh -c \
  "node dist/cli/backup-get.js '$TARGET' | mongorestore --uri \"\$MONGODB_URI\" --archive --gzip --drop --nsExclude '*.job_locks'"
echo "Restore finished."
