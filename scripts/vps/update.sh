#!/usr/bin/env bash
# Starts or updates the server from the checked-out release, on the host. The database is brought to the new schema
# while the release that is running goes on answering, and only then are its containers replaced: `up` on its own
# removes them before its migration step starts, and leaves them removed when that step fails.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
compose=(docker compose -f docker-compose.prod.yml)

"${compose[@]}" build app
"${compose[@]}" up -d --wait mysql redis
if ! "${compose[@]}" run --rm --no-deps migrate; then
  echo "ERROR: the migration did not finish; the release that was running was not replaced." >&2
  exit 1
fi
"${compose[@]}" up -d
# What reads its files or an address once, at start: the proxy (its templates and where the app is) and the scripts.
"${compose[@]}" restart proxy ops backup-offsite
