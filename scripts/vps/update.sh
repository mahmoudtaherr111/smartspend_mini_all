#!/usr/bin/env bash
# Starts or updates the server from a tagged image (pulled from SMARTSPEND_IMAGE when configured, or built locally
# under the current git SHA so the previous image stays available for rollback). The database is brought to the new
# schema while the release that is running goes on answering, and only then are its containers replaced: `up` on its
# own removes them before its migration step starts, and leaves them removed when that step fails.
#
#   update.sh                          pull SMARTSPEND_IMAGE:SMARTSPEND_IMAGE_TAG (if SMARTSPEND_IMAGE has a `/`), else build locally
#   update.sh --image <repo[:tag]>     pull the specified image without building on the host
#   update.sh --tag <tag>              use the specified image tag
#   update.sh --build                  force a local build even when SMARTSPEND_IMAGE points at a registry
#
# A migration the running release cannot work beside (db/app-stop.ts) is refused with 3 before anything is changed. The
# app and the jobs are then stopped first, and people are told the server is being worked on until the new release is up.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
compose=(docker compose -f docker-compose.prod.yml)

# Load only image settings from .env when not already set in the environment.
if [ -f "${ENV_FILE:-.env}" ]; then
  while IFS='=' read -r key value || [ -n "$key" ]; do
    key="${key//[$' \r']/}"
    case "$key" in
      SMARTSPEND_IMAGE | SMARTSPEND_IMAGE_TAG) ;;
      *) continue ;;
    esac
    [ -n "${!key:-}" ] && continue
    value="${value%$'\r'}"
    value="${value%\"}" && value="${value#\"}"
    value="${value%\'}" && value="${value#\'}"
    export "$key=$value"
  done <"${ENV_FILE:-.env}"
fi

FORCE_BUILD=false
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --image)
      [ "$#" -ge 2 ] || { echo "ERROR: --image requires a value" >&2; exit 1; }
      IMAGE_ARG="$2"
      LAST_PART="${IMAGE_ARG##*/}"
      if [[ "${LAST_PART}" == *:* ]]; then
        SMARTSPEND_IMAGE="${IMAGE_ARG%:*}"
        SMARTSPEND_IMAGE_TAG="${IMAGE_ARG##*:}"
      else
        SMARTSPEND_IMAGE="${IMAGE_ARG}"
      fi
      shift 2
      ;;
    --tag)
      [ "$#" -ge 2 ] || { echo "ERROR: --tag requires a value" >&2; exit 1; }
      SMARTSPEND_IMAGE_TAG="$2"
      shift 2
      ;;
    --build)
      FORCE_BUILD=true
      shift
      ;;
    *)
      echo "ERROR: unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

SMARTSPEND_IMAGE="${SMARTSPEND_IMAGE:-smartspend-api}"
PULL_MODE=false
if [ "${FORCE_BUILD}" != "true" ] && [[ "${SMARTSPEND_IMAGE}" == */* ]]; then
  PULL_MODE=true
fi

if [ -z "${SMARTSPEND_IMAGE_TAG:-}" ]; then
  if [ "${PULL_MODE}" = "true" ]; then
    SMARTSPEND_IMAGE_TAG="latest"
  else
    SMARTSPEND_IMAGE_TAG="$(git rev-parse --short HEAD 2>/dev/null || echo latest)"
  fi
fi
export SMARTSPEND_IMAGE SMARTSPEND_IMAGE_TAG

if [ "${PULL_MODE}" = "true" ]; then
  echo "Pulling image ${SMARTSPEND_IMAGE}:${SMARTSPEND_IMAGE_TAG}..."
  "${compose[@]}" pull app
else
  echo "Building image ${SMARTSPEND_IMAGE}:${SMARTSPEND_IMAGE_TAG}..."
  "${compose[@]}" build app
fi

"${compose[@]}" up -d --wait mysql redis
migrated=0
"${compose[@]}" run --rm --no-deps migrate || migrated=$?
if [ "$migrated" = 3 ]; then
  running="$("${compose[@]}" ps -q app worker)"
  "${compose[@]}" stop app worker
  # Said once, by the run that stopped them: one that goes on from a stopped migration is past that moment.
  if [ -n "$running" ]; then
    sleep 1
    echo "The app and the jobs are stopped. Keep this moment, the data was still as before the update: $(date -u '+%Y-%m-%d %H:%M:%S') UTC"
  fi
  if ! "${compose[@]}" run --rm --no-deps migrate node dist/migrate.js --app-stopped; then
    echo "ERROR: the migration did not finish. The app and the jobs stay stopped: the release that was running must not" >&2
    echo "write to this database. Run update.sh again, it goes on from where it stopped; or go back to the data of" >&2
    echo "the moment printed when the app was stopped, and the release before (docs/guides/vps-move-plan.md, \"Updating and going back\")." >&2
    exit 1
  fi
elif [ "$migrated" != 0 ]; then
  echo "ERROR: the migration did not finish; the release that was running was not replaced." >&2
  exit 1
fi
if [ "${PULL_MODE}" = "true" ]; then
  "${compose[@]}" up -d --no-build
else
  "${compose[@]}" up -d
fi
# What reads its files or an address once, at start: the proxy (its templates and where the app is) and the scripts.
"${compose[@]}" restart proxy ops backup-offsite
