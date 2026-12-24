#!/usr/bin/env bash
# Goes back to another release:
#
#   rollback.sh --git-ref <ref>                    the code only; the data stays as it is
#   rollback.sh --git-ref <ref> --db-backup <name> the data too, from that full backup (what was saved since is set aside)
#
# The code alone is the usual way: a migration only adds, so the release before it still runs on the new schema
# (db/AGENTS.md).
set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
APP_CONTAINER="${APP_CONTAINER:-smartspend-app}"
WORKER_CONTAINER="${WORKER_CONTAINER:-smartspend-worker}"
HEALTH_ENDPOINT="${HEALTH_ENDPOINT:-http://127.0.0.1:3000/health}"

TARGET_COMMIT_OR_TAG=""
DB_BACKUP=""
FORCE_ROLLBACK=false

while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --git-ref)
      TARGET_COMMIT_OR_TAG="$2"
      shift 2
      ;;
    --db-backup)
      DB_BACKUP="$2"
      shift 2
      ;;
    -f|--force|-y|--yes)
      FORCE_ROLLBACK=true
      shift
      ;;
    *)
      echo "ERROR: unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [ -z "${TARGET_COMMIT_OR_TAG}" ] && [ -z "${DB_BACKUP}" ]; then
  echo "ERROR: name a release with --git-ref, a backup with --db-backup, or both." >&2
  exit 1
fi

if [ "${FORCE_ROLLBACK}" != "true" ]; then
  echo "Target Code Ref:  ${TARGET_COMMIT_OR_TAG:-'(none - keeping current code)'}"
  echo "Database Backup:  ${DB_BACKUP:-'(none - keeping current database)'}"
  read -p "Proceed with rollback? (y/N): " -r CONFIRM
  if [[ ! "$CONFIRM" =~ ^[Yy]$ ]]; then
    echo "Rollback cancelled by operator."
    exit 0
  fi
fi

if [ -n "${DB_BACKUP}" ]; then
  bash "${SCRIPT_DIR}/restore.sh" --yes --backup "${DB_BACKUP}"
fi

if [ -n "${TARGET_COMMIT_OR_TAG}" ]; then
  echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Checking out target code ref: ${TARGET_COMMIT_OR_TAG}..."
  cd "${PROJECT_ROOT}"
  git checkout "${TARGET_COMMIT_OR_TAG}"

  echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Rebuilding production container..."
  docker compose -f docker-compose.prod.yml build app
  # --no-deps: the older release must not run its migration step against the newer database.
  # The API and the scheduled jobs are two containers of one image: one left behind would run the other release's code.
  if docker compose -f docker-compose.prod.yml config --services | grep -qx worker; then
    docker compose -f docker-compose.prod.yml up -d --no-deps app worker
  else
    # A release from before the jobs had their own container runs them in the API.
    docker rm -f "${WORKER_CONTAINER}" >/dev/null 2>&1 || true
    docker compose -f docker-compose.prod.yml up -d --no-deps app
  fi
fi

echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Verifying post-rollback health status..."
HEALTHY=false
for i in $(seq 1 30); do
  sleep 2
  HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" "${HEALTH_ENDPOINT}" 2>/dev/null || true)
  if [ "${HTTP_CODE}" = "200" ]; then
    HEALTHY=true
    break
  fi
  echo "  Waiting for healthcheck to respond 200 (attempt $i/30)..."
done

if [ "${HEALTHY}" = "true" ]; then
  echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Rollback completed successfully and application is healthy."
  exit 0
else
  echo "ERROR: Health check failed following rollback. Review container logs immediately: docker logs ${APP_CONTAINER}" >&2
  exit 1
fi
