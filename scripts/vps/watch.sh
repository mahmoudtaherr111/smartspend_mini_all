#!/usr/bin/env bash
# One look at the server from beside it, run every minute by ops-loop.sh. It does not depend on the app or the worker,
# and each problem is sent to ALERT_WEBHOOK_URL, at most once an hour. When nothing is wrong it calls HEARTBEAT_URL:
# an outside service that stops hearing it rings, which is how a server that is wholly down is noticed.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

require ALERT_WEBHOOK_URL
NOTES="$BACKUP_DIR/.work/watch"
mkdir -p "$NOTES"
NOW="$(date +%s)"
PROBLEMS=0
: "${APP_READY_URL=http://app:3000/ready}"
: "${WORKER_HEALTH_URL=http://worker:3000/health}"
: "${CERT_ADDRESS=proxy:443}"
: "${DISK_PATH=${BINLOG_DIR:-$BACKUP_DIR}}"
RESERVE="$BACKUP_DIR/disk.reserve"

# alert <name> <message>. The hour of quiet starts only once the message was taken.
alert() {
  PROBLEMS=$((PROBLEMS + 1))
  log "ALERT $1: $2"
  local last
  last="$(cat "$NOTES/$1" 2>/dev/null || echo 0)"
  [ $((NOW - last)) -lt 3600 ] && return 0
  if send "$2"; then
    echo "$NOW" >"$NOTES/$1"
  fi
}

backups() {
  local status="$BACKUP_DIR/status/offsite" started checked full binlog
  started="$(cat "$NOTES/started" 2>/dev/null || true)"
  [ -n "$started" ] || { started="$NOW" && echo "$NOW" >"$NOTES/started"; }
  if [ ! -f "$status" ]; then
    # A new server has a first half hour to make its first copy; no heartbeat is sent until there is one.
    if [ $((NOW - started)) -gt 1800 ]; then
      alert backup-none "مفيش أي نسخة احتياطية برة السيرفر."
    else
      PROBLEMS=$((PROBLEMS + 1))
    fi
    return
  fi
  checked="$(manifest_value "$status" checked_epoch)"
  full="$(manifest_value "$status" full_epoch)"
  binlog="$(manifest_value "$status" binlog_epoch)"
  [ $((NOW - ${checked:-0})) -le 1800 ] || alert backup-stopped "نقل النسخ برة السيرفر واقف من أكتر من نص ساعة."
  [ $((NOW - ${full:-0})) -le 93600 ] || alert backup-full-old "آخر نسخة كاملة برة السيرفر أقدم من 26 ساعة."
  [ $((NOW - ${binlog:-0})) -le 1800 ] || alert backup-binlog-old "آخر تغييرات برة السيرفر أقدم من نص ساعة."
}

disk() {
  local used gigabytes="${BACKUP_DISK_RESERVE_GB:-5}"
  used="$(df -P "$DISK_PATH" | awk 'NR==2 {gsub("%", "", $5); print $5}')"
  if [ "${used:-0}" -ge "${DISK_FULL_PERCENT:-95}" ] && [ -f "$RESERVE" ]; then
    # A full disk stops every save without an error: the space set aside for this moment is given back.
    rm -f -- "${RESERVE:?}"
    alert disk-full "الديسك اتملى ($used%) واتمسح ملف المساحة الاحتياطي. كبّر الديسك دلوقتي."
  elif [ "${used:-0}" -ge "${DISK_ALERT_PERCENT:-70}" ]; then
    alert disk "الديسك وصل $used%. كبّره أو فضّي مساحة."
  elif [ "${used:-0}" -lt 60 ] && [ ! -f "$RESERVE" ] && [ "$gigabytes" -gt 0 ]; then
    dd if=/dev/zero of="$RESERVE" bs=1048576 count=$((gigabytes * 1024)) status=none || rm -f -- "${RESERVE:?}"
  fi
}

# ready <name> <url> <message>: two failures in a row, so a restart is not an alarm.
ready() {
  [ -n "$2" ] || return 0
  local failed="${NOTES:?}/${1:?}.failed"
  if curl -fsS -m 10 "$2" >/dev/null 2>&1; then
    rm -f -- "${failed:?}"
  elif [ -f "$failed" ]; then
    alert "$1" "$3"
  else
    PROBLEMS=$((PROBLEMS + 1))
    touch "$failed"
  fi
}

jobs() {
  local ran
  ran="$(query "SELECT COUNT(*) FROM \`$DB_NAME\`.scheduled_job_runs WHERE started_at > UTC_TIMESTAMP() - INTERVAL 15 MINUTE" 2>/dev/null)"
  if [ -z "$ran" ]; then
    alert database "قاعدة البيانات مش بترد."
  elif [ "$ran" = 0 ] && [ $((NOW - $(cat "$NOTES/started" 2>/dev/null || echo "$NOW"))) -gt 900 ]; then
    alert jobs "المهام في الخلفية واقفة من ربع ساعة."
  fi
}

certificate() {
  [ -n "$CERT_ADDRESS" ] || return 0
  require SMARTSPEND_DOMAIN
  local served
  served="$(echo | openssl s_client -connect "$CERT_ADDRESS" -servername "$SMARTSPEND_DOMAIN" 2>/dev/null)"
  printf '%s' "$served" | openssl x509 -noout -checkend $((14 * 86400)) >/dev/null 2>&1 ||
    alert certificate "شهادة HTTPS باقي عليها أقل من أسبوعين أو البروكسي مش بيرد."
}

backups
disk
ready app "$APP_READY_URL" "السيرفر مش جاهز: التطبيق أو قاعدة البيانات أو Redis."
ready worker "$WORKER_HEALTH_URL" "السيرفر اللي بيشغل المهام مش بيرد."
jobs
certificate

if [ "$PROBLEMS" -eq 0 ] && [ -n "${HEARTBEAT_URL:-}" ]; then
  curl -fsS -m 10 "$HEARTBEAT_URL" >/dev/null || log "The heartbeat was not taken"
fi
