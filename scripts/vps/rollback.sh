#!/usr/bin/env bash
# Goes back to another release:
#
#   rollback.sh --git-ref <ref>                    the code only; the data stays as it is
#   rollback.sh --git-ref <ref> --db-backup <name> the data too, from that full backup (what was saved since is set aside)
#
# The code alone is the usual way: a migration only adds, so the release before it still runs on the new schema
# (db/AGENTS.md). One that does not is named in the database, and in the backups taken after it (db/app-stop.ts): a
# release from before it is refused, unless the data goes back to before it too.
set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"
APP_CONTAINER="${APP_CONTAINER:-smartspend-app}"
WORKER_CONTAINER="${WORKER_CONTAINER:-smartspend-worker}"
HEALTH_ENDPOINT="${HEALTH_ENDPOINT:-http://127.0.0.1:3000/health}"

TARGET_COMMIT_OR_TAG=""
IMAGE_TAG=""
DB_BACKUP=""
FORCE_ROLLBACK=false

while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --git-ref)
      TARGET_COMMIT_OR_TAG="$2"
      shift 2
      ;;
    --image-tag)
      IMAGE_TAG="$2"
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

if [ -z "${TARGET_COMMIT_OR_TAG}" ] && [ -z "${IMAGE_TAG}" ] && [ -z "${DB_BACKUP}" ]; then
  echo "ERROR: name a release with --git-ref, an image with --image-tag, a backup with --db-backup, or a combination." >&2
  exit 1
fi

if [ -n "${IMAGE_TAG}" ] && [ -z "${TARGET_COMMIT_OR_TAG}" ]; then
  stops="$(app_stops)" || fail "the database does not say which migrations it went through, so nothing was changed"
  if [ -n "${stops}" ]; then
    fail "this database passed ${stops}; pass --git-ref alongside --image-tag so compatibility can be verified"
  fi
fi

if [ -n "${TARGET_COMMIT_OR_TAG}" ]; then
  git -C "${PROJECT_ROOT}" rev-parse --verify --quiet "${TARGET_COMMIT_OR_TAG}^{commit}" >/dev/null ||
    fail "no such release: ${TARGET_COMMIT_OR_TAG}"
  if [ -n "${DB_BACKUP}" ]; then
    [ -f "${BACKUP_DIR}/full/${DB_BACKUP}/manifest" ] || fail "no whole full backup named ${DB_BACKUP} in ${BACKUP_DIR}/full"
    stops="$(sed -n 's/^app_stop=//p' "${BACKUP_DIR}/full/${DB_BACKUP}/manifest")"
  else
    stops="$(app_stops)" || fail "the database does not say which migrations it went through, so nothing was changed"
  fi
  for stop in ${stops}; do
    git -C "${PROJECT_ROOT}" cat-file -e "${TARGET_COMMIT_OR_TAG}:db/migrations/${stop}.sql" 2>/dev/null ||
      fail "${TARGET_COMMIT_OR_TAG} cannot read this data: it is from before ${stop}. Nothing was changed. Go back to the data from before that update too (docs/guides/vps-move-plan.md, \"Updating and going back\")"
  done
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
  if [ -n "${TARGET_COMMIT_OR_TAG}" ]; then
    # The release that is running now does not run on the older data.
    bash "${SCRIPT_DIR}/restore.sh" --yes --leave-stopped --backup "${DB_BACKUP}"
    trap 'status=$?; [ "$status" = 0 ] || echo "The data is back and the app is stopped: run rollback.sh --git-ref ${TARGET_COMMIT_OR_TAG} once this is solved." >&2' EXIT
  else
    bash "${SCRIPT_DIR}/restore.sh" --yes --backup "${DB_BACKUP}"
  fi
fi

if [ -n "${TARGET_COMMIT_OR_TAG}" ] || [ -n "${IMAGE_TAG}" ]; then
  cd "${PROJECT_ROOT}"
  TARGET_IMAGE="${SMARTSPEND_IMAGE:-smartspend-api}"
  if [ -n "${TARGET_COMMIT_OR_TAG}" ]; then
    echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Checking out target code ref: ${TARGET_COMMIT_OR_TAG}..."
    git checkout "${TARGET_COMMIT_OR_TAG}"
    TARGET_TAG="${IMAGE_TAG:-$(git -C "${PROJECT_ROOT}" rev-parse --short "${TARGET_COMMIT_OR_TAG}^{commit}" 2>/dev/null || echo latest)}"
  else
    TARGET_TAG="${IMAGE_TAG}"
  fi
  export SMARTSPEND_IMAGE="${TARGET_IMAGE}"
  export SMARTSPEND_IMAGE_TAG="${TARGET_TAG}"

  USE_NO_BUILD=false
  if [[ "${TARGET_IMAGE}" == */* ]]; then
    echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Pulling image ${TARGET_IMAGE}:${TARGET_TAG}..."
    docker compose -f docker-compose.prod.yml pull app
    USE_NO_BUILD=true
  elif docker image inspect "${TARGET_IMAGE}:${TARGET_TAG}" >/dev/null 2>&1; then
    echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Reusing existing image ${TARGET_IMAGE}:${TARGET_TAG}..."
    USE_NO_BUILD=true
  else
    echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Image ${TARGET_IMAGE}:${TARGET_TAG} not found locally; rebuilding production container..."
    docker compose -f docker-compose.prod.yml build app
  fi

  UP_ARGS=(up -d --no-deps)
  [ "${USE_NO_BUILD}" = "true" ] && UP_ARGS+=(--no-build)
  # --no-deps: the older release must not run its migration step against the newer database.
  # The API and the scheduled jobs are two containers of one image: one left behind would run the other release's code.
  if docker compose -f docker-compose.prod.yml config --services | grep -qx worker; then
    docker compose -f docker-compose.prod.yml "${UP_ARGS[@]}" app worker
  else
    # A release from before the jobs had their own container runs them in the API.
    docker rm -f "${WORKER_CONTAINER}" >/dev/null 2>&1 || true
    docker compose -f docker-compose.prod.yml "${UP_ARGS[@]}" app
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
