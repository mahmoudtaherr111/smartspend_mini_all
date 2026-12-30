#!/usr/bin/env bash
# ==============================================================================
# SmartSpend AI — Migration Preflight Verification Script
#
#   preflight.sh                       verify DB health, offsite backups, running-release schema, and incoming journal
#   preflight.sh --image <repo[:tag]>  verify incoming migration journal using the specified image
#   preflight.sh --tag <tag>           verify incoming migration journal using the specified tag
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

CLI_IMAGE=""
CLI_TAG=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --image)
      [ "$#" -ge 2 ] || { echo "ERROR: --image requires a value" >&2; exit 1; }
      CLI_IMAGE="$2"
      shift 2
      ;;
    --tag)
      [ "$#" -ge 2 ] || { echo "ERROR: --tag requires a value" >&2; exit 1; }
      CLI_TAG="$2"
      shift 2
      ;;
    *)
      echo "ERROR: unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

classify_doctor_failure() {
  local output="$1"
  if [ -n "${output}" ]; then
    echo "${output}" >&2
  fi
  if printf '%s' "${output}" | grep -Eqi 'ECONNREFUSED|ETIMEDOUT|PROTOCOL_CONNECTION_LOST|Access denied|PUBLIC_KEY_RETRIEVAL|ENOTFOUND|getaddrinfo'; then
    echo "ERROR: PREFLIGHT_FAIL_DATABASE_UNREACHABLE" >&2
  else
    echo "ERROR: PREFLIGHT_FAIL_JOURNAL_DESYNC" >&2
  fi
  exit 1
}

echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] Starting migration preflight verification..."

# Gate 1: databaseHealthy
echo -n "Checking database health... "
if docker exec "${MYSQL_CONTAINER}" mysqladmin ping --protocol=socket --silent >/dev/null 2>&1; then
  echo "OK (database is healthy)"
else
  echo "FAILED!"
  echo "ERROR: PREFLIGHT_FAIL_DATABASE_UNHEALTHY" >&2
  exit 1
fi

# Gate 2: a copy off the server that can bring the data back to a few minutes ago (status written by offsite.sh)
echo -n "Checking the backups off the server... "
STATUS="${BACKUP_DIR}/status/offsite"
NOW_SEC=$(date +%s)
FULL_AT=$(manifest_value "${STATUS}" full_epoch 2>/dev/null || true)
BINLOG_AT=$(manifest_value "${STATUS}" binlog_epoch 2>/dev/null || true)
if [ $((NOW_SEC - ${FULL_AT:-0})) -gt 93600 ] || [ $((NOW_SEC - ${BINLOG_AT:-0})) -gt 900 ]; then
  echo "FAILED!"
  echo "ERROR: PREFLIGHT_FAIL_NO_BACKUP_SNAPSHOT (a full within 26 hours and changes within 15 minutes are needed)" >&2
  exit 1
fi
echo "OK"

# Gate 3a: check live schema drift against the currently running release (0 migrations pending there).
APP_RUNNING="$(docker inspect --format '{{.State.Running}}' "${APP_CONTAINER}" 2>/dev/null | tr -d '\r' || true)"
if [ "${APP_RUNNING}" = "true" ]; then
  echo -n "Checking live schema against running ${APP_CONTAINER}... "
  RUNNING_DOCTOR_STATUS=0
  RUNNING_DOCTOR_OUTPUT="$(docker exec "${APP_CONTAINER}" node dist/db-doctor.js --strict 2>&1)" || RUNNING_DOCTOR_STATUS=$?
  if [ "${RUNNING_DOCTOR_STATUS}" -eq 0 ]; then
    echo "OK"
  else
    echo "FAILED!"
    classify_doctor_failure "${RUNNING_DOCTOR_OUTPUT}"
  fi
else
  echo "Note: ${APP_CONTAINER} is not running; skipping running-release schema check."
fi

# Resolve the target image for the incoming migration journal check without falling back to a non-existent :latest
# after local SHA-tagged deploys.
RESOLVED_IMAGE="${SMARTSPEND_IMAGE:-}"
RESOLVED_TAG="${SMARTSPEND_IMAGE_TAG:-}"
if [ -n "${CLI_IMAGE}" ]; then
  RESOLVED_IMAGE="$(image_repo "${CLI_IMAGE}")"
  CLI_EMBEDDED_TAG="$(image_tag "${CLI_IMAGE}")"
  [ -n "${CLI_EMBEDDED_TAG}" ] && RESOLVED_TAG="${CLI_EMBEDDED_TAG}"
fi
if [ -n "${CLI_TAG}" ]; then
  RESOLVED_TAG="${CLI_TAG}"
fi
if [ -z "${RESOLVED_TAG}" ]; then
  ACTIVE_REF="$(running_app_image)"
  [ -z "${ACTIVE_REF}" ] && ACTIVE_REF="$(deploy_state_get ACTIVE_IMAGE)"
  if [ -n "${ACTIVE_REF}" ]; then
    ACTIVE_REPO="$(image_repo "${ACTIVE_REF}")"
    ACTIVE_TAG="$(image_tag "${ACTIVE_REF}")"
    [ -z "${RESOLVED_IMAGE}" ] && RESOLVED_IMAGE="${ACTIVE_REPO}"
    [ -n "${ACTIVE_TAG}" ] && RESOLVED_TAG="${ACTIVE_TAG}"
  fi
fi
export SMARTSPEND_IMAGE="${RESOLVED_IMAGE:-smartspend-api}"
export SMARTSPEND_IMAGE_TAG="${RESOLVED_TAG:-latest}"

# Gate 3b: check DB connectivity and verify __drizzle_migrations matches a prefix of the incoming image's journal,
# printing any pending migrations without failing on unapplied schema additions.
echo -n "Checking incoming migration journal (${SMARTSPEND_IMAGE}:${SMARTSPEND_IMAGE_TAG})... "
cd "${PROJECT_ROOT}"
DOCTOR_STATUS=0
DOCTOR_OUTPUT="$(docker compose -f docker-compose.prod.yml run --rm --no-deps migrate node dist/db-doctor.js --check-journal 2>&1)" || DOCTOR_STATUS=$?
if [ "${DOCTOR_STATUS}" -eq 0 ]; then
  echo "OK"
  if [ -n "${DOCTOR_OUTPUT}" ]; then
    echo "${DOCTOR_OUTPUT}"
  fi
else
  echo "FAILED!"
  classify_doctor_failure "${DOCTOR_OUTPUT}"
fi

echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] All preflight checks PASSED. Ready for migration."
exit 0
