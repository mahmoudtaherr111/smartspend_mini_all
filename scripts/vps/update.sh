#!/usr/bin/env bash
# Starts or updates the server from a tagged image (pulled from SMARTSPEND_IMAGE when configured, or built locally
# under the current 7-character git SHA so the previous image stays available for rollback). The database is brought to
# the new schema while the release that is running goes on answering, and only then are its containers replaced: `up`
# on its own removes them before its migration step starts, and leaves them removed when that step fails.
#
#   update.sh                          pull SMARTSPEND_IMAGE:SMARTSPEND_IMAGE_TAG (if SMARTSPEND_IMAGE has a `/`), else build locally
#   update.sh --image <repo[:tag]>     pull the specified image without building on the host
#   update.sh --tag <tag>              use the specified image tag
#   update.sh --build                  force a local build even when SMARTSPEND_IMAGE points at a registry
#
# A migration the running release cannot work beside (db/app-stop.ts) is refused with 3 before anything is changed. The
# app and the jobs are then stopped first, and people are told the server is being worked on until the new release is up.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

cd "${PROJECT_ROOT}"
compose=(docker compose -f docker-compose.prod.yml)

FORCE_BUILD=false
EXPLICIT_TAG=false
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --image)
      [ "$#" -ge 2 ] || { echo "ERROR: --image requires a value" >&2; exit 1; }
      IMAGE_ARG="$2"
      SMARTSPEND_IMAGE="$(image_repo "${IMAGE_ARG}")"
      EMBEDDED_TAG="$(image_tag "${IMAGE_ARG}")"
      if [ -n "${EMBEDDED_TAG}" ]; then
        SMARTSPEND_IMAGE_TAG="${EMBEDDED_TAG}"
        EXPLICIT_TAG=true
      fi
      shift 2
      ;;
    --tag)
      [ "$#" -ge 2 ] || { echo "ERROR: --tag requires a value" >&2; exit 1; }
      SMARTSPEND_IMAGE_TAG="$2"
      EXPLICIT_TAG=true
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

IMAGE_CONFIGURED=true
if [ -z "${SMARTSPEND_IMAGE:-}" ]; then
  IMAGE_CONFIGURED=false
  SMARTSPEND_IMAGE="smartspend-api"
fi

PULL_MODE=false
if [ "${FORCE_BUILD}" != "true" ] && [[ "${SMARTSPEND_IMAGE}" == */* ]]; then
  PULL_MODE=true
fi

if [ "${FORCE_BUILD}" = "true" ] && [ "${EXPLICIT_TAG}" != "true" ] && { [ -z "${SMARTSPEND_IMAGE_TAG:-}" ] || [ "${SMARTSPEND_IMAGE_TAG}" = "latest" ]; }; then
  SHA_TAG="$(git rev-parse HEAD 2>/dev/null | cut -c1-7 || true)"
  [ -n "${SHA_TAG}" ] && SMARTSPEND_IMAGE_TAG="${SHA_TAG}"
fi

if [ -z "${SMARTSPEND_IMAGE_TAG:-}" ]; then
  if [ "${PULL_MODE}" = "true" ]; then
    SMARTSPEND_IMAGE_TAG="latest"
  else
    SMARTSPEND_IMAGE_TAG="$(git rev-parse HEAD 2>/dev/null | cut -c1-7 || true)"
    SMARTSPEND_IMAGE_TAG="${SMARTSPEND_IMAGE_TAG:-latest}"
  fi
fi
export SMARTSPEND_IMAGE SMARTSPEND_IMAGE_TAG
TARGET_IMAGE_REF="${SMARTSPEND_IMAGE}:${SMARTSPEND_IMAGE_TAG}"

# Capture the currently running image before replacing containers so rollback.sh --previous can restore it.
CURRENT_IMAGE="$(running_app_image)"
if [ -z "${CURRENT_IMAGE}" ]; then
  CURRENT_IMAGE="$(deploy_state_get ACTIVE_IMAGE)"
fi
if [ -n "${CURRENT_IMAGE}" ] && [ "${CURRENT_IMAGE}" != "${TARGET_IMAGE_REF}" ]; then
  PREV_IMAGE="${CURRENT_IMAGE}"
else
  if [ -n "${CURRENT_IMAGE}" ] && [ "${CURRENT_IMAGE}" = "${TARGET_IMAGE_REF}" ]; then
    echo "WARNING: deploying the same image reference (${TARGET_IMAGE_REF}) that is already active; PREV_IMAGE will not change. Use an immutable SHA or release tag (not latest) so rollback.sh --previous can revert." >&2
  fi
  PREV_IMAGE="$(deploy_state_get PREV_IMAGE)"
fi

if [ "${PULL_MODE}" = "true" ]; then
  echo "Pulling image ${TARGET_IMAGE_REF}..."
  "${compose[@]}" pull app
else
  if [ "${IMAGE_CONFIGURED}" = "false" ]; then
    echo "WARNING: SMARTSPEND_IMAGE is not set; falling back to a local Docker build on this host. Set SMARTSPEND_IMAGE (e.g. ghcr.io/<owner>/<repo>) in .env or pass --image to pull pre-built CI images." >&2
  fi
  echo "Building image ${TARGET_IMAGE_REF}..."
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
  if [ "${SMARTSPEND_IMAGE_TAG}" != "latest" ]; then
    docker tag "${TARGET_IMAGE_REF}" "${SMARTSPEND_IMAGE}:latest"
  fi
fi

deploy_state_save "${TARGET_IMAGE_REF}" "${PREV_IMAGE}"

# What reads its files or an address once, at start: the proxy (its templates and where the app is) and the scripts.
"${compose[@]}" restart proxy ops backup-offsite
