#!/usr/bin/env bash
# The `ops` container's schedule: binary logs every five minutes, a full once a day at BACKUP_FULL_HOUR_UTC (and at
# once when there is none, or when a restore asked for one), and a look at the server every minute.
set -uo pipefail
here="$(dirname "$0")"
# shellcheck source=lib.sh
. "$here/lib.sh"

require BACKUP_PUBLIC_KEY_FILE ALERT_WEBHOOK_URL HEARTBEAT_URL SMARTSPEND_DOMAIN MYSQL_PWD
hour="${BACKUP_FULL_HOUR_UTC:-0}"
mkdir -p "$BACKUP_DIR/.work" "$BACKUP_DIR/full"
# Work a restart cut short.
for leftover in "${BACKUP_DIR:?}"/.work/2* "${BACKUP_DIR:?}"/.work/*.gz.enc*; do
  [ -e "$leftover" ] && rm -rf -- "${leftover:?}"
done

full_due() {
  [ -f "$BACKUP_DIR/.work/full-now" ] && return 0
  local newest
  newest="$(for m in "$BACKUP_DIR"/full/*/manifest; do [ -f "$m" ] && basename "$(dirname "$m")"; done | tail -n 1)"
  [ -z "$newest" ] && return 0
  [ "${newest%%T*}" != "$(date -u +%Y%m%d)" ] && [ "$((10#$(date -u +%H)))" -ge "$hour" ]
}

full_pid=""
shipped=0
while :; do
  if { [ -z "$full_pid" ] || ! kill -0 "$full_pid" 2>/dev/null; } && full_due; then
    rm -f -- "${BACKUP_DIR:?}/.work/full-now"
    (bash "$here/backup.sh" full || send "النسخة الاحتياطية الكاملة فشلت.") &
    full_pid=$!
  fi
  if [ $(($(date +%s) - shipped)) -ge 290 ]; then
    shipped="$(date +%s)"
    bash "$here/backup.sh" binlogs || log "Binary logs were not copied"
  fi
  bash "$here/watch.sh"
  sleep 60
done
