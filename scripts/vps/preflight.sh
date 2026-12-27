#!/usr/bin/env bash
# ==============================================================================
# SmartSpend AI — Migration Preflight Verification Script
# Requirements: OPS-01, Feature 21 (vps-deployment-infra.test.ts Test 3)
# ==============================================================================

set -eo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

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

# Gate 3: journalValid (db-doctor, run from this build inside the database's network)
# Pending migrations are expected before a release migration, so only schema differences or a missing journal fail.
echo -n "Checking migration journal and schema... "
cd "${PROJECT_ROOT}"
DOCTOR_STATUS=0
DOCTOR_OUTPUT="$(docker compose -f docker-compose.prod.yml run --rm --no-deps migrate node dist/db-doctor.js --strict --allow-pending 2>&1)" || DOCTOR_STATUS=$?
if [ "${DOCTOR_STATUS}" -eq 0 ]; then
  echo "OK"
  if [ -n "${DOCTOR_OUTPUT}" ]; then
    echo "${DOCTOR_OUTPUT}"
  fi
else
  echo "FAILED!"
  if [ -n "${DOCTOR_OUTPUT}" ]; then
    echo "${DOCTOR_OUTPUT}" >&2
  fi
  if printf '%s' "${DOCTOR_OUTPUT}" | grep -Eqi 'ECONNREFUSED|ETIMEDOUT|PROTOCOL_CONNECTION_LOST|Access denied|PUBLIC_KEY_RETRIEVAL|ENOTFOUND|getaddrinfo'; then
    echo "ERROR: PREFLIGHT_FAIL_DATABASE_UNREACHABLE" >&2
  else
    echo "ERROR: PREFLIGHT_FAIL_JOURNAL_DESYNC" >&2
  fi
  exit 1
fi

echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] All preflight checks PASSED. Ready for migration."
exit 0
