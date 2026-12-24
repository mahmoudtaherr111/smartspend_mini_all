#!/usr/bin/env bash
# Starts or updates the server from the checked-out release, on the host. The database is brought to the new schema
# while the release that is running goes on answering, and only then are its containers replaced: `up` on its own
# removes them before its migration step starts, and leaves them removed when that step fails.
#
# A migration the running release cannot work beside (db/app-stop.ts) is refused with 3 before anything is changed. The
# app and the jobs are then stopped first, and people are told the server is being worked on until the new release is up.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
compose=(docker compose -f docker-compose.prod.yml)

"${compose[@]}" build app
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
"${compose[@]}" up -d
# What reads its files or an address once, at start: the proxy (its templates and where the app is) and the scripts.
"${compose[@]}" restart proxy ops backup-offsite
