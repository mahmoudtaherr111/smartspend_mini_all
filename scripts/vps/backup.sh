#!/usr/bin/env bash
# Takes one kind of copy into BACKUP_DIR, sealed with BACKUP_PUBLIC_KEY_FILE:
#
#   backup.sh full      the whole database, read from one snapshot, in full/<time>/
#   backup.sh binlogs   every binary log MySQL has closed since the oldest full kept, in binlog/<server>/
#
# A copy appears only when it is whole. A full is built aside, checked for the dump's closing line, and moved into
# place with its manifest; a binary log is written and then marked by its checksum file. offsite.sh takes them off
# the server, and restore.sh accepts nothing without the manifest or the mark.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

require BACKUP_PUBLIC_KEY_FILE MYSQL_PWD
[ -f "$BACKUP_PUBLIC_KEY_FILE" ] || fail "BACKUP_PUBLIC_KEY_FILE does not exist: $BACKUP_PUBLIC_KEY_FILE"
umask 077
mkdir -p "$BACKUP_DIR/full" "$BACKUP_DIR/binlog" "$BACKUP_DIR/.work" "$BACKUP_DIR/status"
# The status folder holds no data and is read by others.
chmod 755 "$BACKUP_DIR/status"

# Newest last; the names are UTC times.
fulls() {
  local manifest
  for manifest in "$BACKUP_DIR"/full/*/manifest; do
    [ -f "$manifest" ] && dirname "$manifest"
  done
  return 0
}

# The dump is written, then its sealed copy beside it: a full that has no room for both is not started, because it
# would fill the disk the database lives on. The last full says how large this one is; before there is one, the data.
room_for_full() {
  local last need total free
  last="$(fulls | tail -n 1)"
  if [ -n "$last" ]; then
    need=$(($(manifest_value "$last/manifest" bytes) * 12 / 5))
  else
    need="$(query "SELECT COALESCE(SUM(data_length), 0) DIV 2 FROM information_schema.tables WHERE table_schema = '$DB_NAME'")"
  fi
  read -r total free < <(df -Pk "$BACKUP_DIR" | awk 'NR==2 {print $2, $4}')
  [ $((free - need / 1024)) -ge $((total * (100 - ${DISK_FULL_PERCENT:-95}) / 100)) ] ||
    fail "no room for a full backup: about $((need / 1048576)) MB more would take the disk past ${DISK_FULL_PERCENT:-95}%"
}

take_full() {
  local stamp work closing position ended stops
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  work="$BACKUP_DIR/.work/$stamp"
  [ ! -e "$BACKUP_DIR/full/$stamp" ] || fail "a full backup named $stamp exists"
  room_for_full
  mkdir -p "$work"
  # Not local: the trap runs after this function is gone.
  UNFINISHED="$work"
  trap 'rm -rf -- "${UNFINISHED:?}"' EXIT

  log "Full backup of $DB_NAME"
  table_counts "$DB_NAME" >"$work/counts"
  [ -s "$work/counts" ] || fail "$DB_NAME has no tables to back up"

  # --source-data writes where the snapshot sits in the binary log; the short lock it takes for that gives up after a
  # minute instead of holding every save behind a long read.
  run_mysqldump --single-transaction --quick --routines --triggers --events --hex-blob --no-tablespaces \
    --set-gtid-purged=OFF --source-data=2 --default-character-set=utf8mb4 \
    --init-command="SET SESSION lock_wait_timeout = 60" "$DB_NAME" | gzip -6 >"$work/db.sql.gz"
  # The copy holds the database as it was at some moment before now. A restore to a moment picks a full that ended by
  # then, so never one that already holds what came after it.
  ended="$(date +%s)"

  # Read after the dump: a migration it may hold is named, never missed.
  stops="$(app_stops)"

  closing="$(gzip -dc "$work/db.sql.gz" | tail -n 3)"
  case "$closing" in
    *"-- Dump completed"*) ;;
    *) fail "the dump has no closing line: it did not finish" ;;
  esac
  position="$( (gzip -dc "$work/db.sql.gz" 2>/dev/null || true) | head -n 200 | grep -m 1 'SOURCE_LOG_FILE=' || true)"
  [ -n "$position" ] || fail "the dump does not say where it sits in the binary log"

  seal "$work/db.sql.gz.enc" <"$work/db.sql.gz"
  rm -- "${work:?}/db.sql.gz"
  {
    echo "stamp=$stamp"
    echo "created_epoch=$ended"
    echo "database=$DB_NAME"
    echo "server_uuid=$(query 'SELECT @@server_uuid')"
    echo "binlog_file=$(printf '%s' "$position" | sed -E "s/.*SOURCE_LOG_FILE='([^']+)'.*/\1/")"
    echo "binlog_pos=$(printf '%s' "$position" | sed -E 's/.*SOURCE_LOG_POS=([0-9]+).*/\1/')"
    echo "sha256=$(checksum "$work/db.sql.gz.enc")"
    echo "bytes=$(wc -c <"$work/db.sql.gz.enc" | tr -d ' ')"
    [ -z "$stops" ] || printf '%s\n' "$stops" | sed 's/^/app_stop=/'
    cat "$work/counts"
  } >"$work/manifest"
  rm -- "${work:?}/counts"
  mv "$work" "$BACKUP_DIR/full/$stamp"
  trap - EXIT
  log "Full backup $stamp is whole"
  prune
}

# This server keeps the newest few: offsite.sh holds the rest of the history elsewhere.
prune() {
  local keep="${BACKUP_LOCAL_KEEP:-3}" all count oldest uuid first file name old
  all="$(fulls)"
  count="$(printf '%s\n' "$all" | grep -c . || true)"
  if [ "$count" -gt "$keep" ]; then
    printf '%s\n' "$all" | head -n "$((count - keep))" | while read -r old; do
      rm -rf -- "${old:?}"
    done
  fi
  oldest="$(fulls | head -n 1)"
  [ -n "$oldest" ] || return 0
  uuid="$(manifest_value "$oldest/manifest" server_uuid)"
  first="$(manifest_value "$oldest/manifest" binlog_file)"
  for file in "$BACKUP_DIR/binlog/$uuid"/*.gz.enc; do
    [ -f "$file" ] || continue
    name="$(basename "$file" .gz.enc)"
    if [[ "$name" < "$first" ]]; then
      rm -f -- "${file:?}" "${file:?}.key" "${file%.gz.enc}.sha256"
    fi
  done
}

read_binlog() {
  if [ -n "${BINLOG_DIR:-}" ]; then
    cat "$BINLOG_DIR/$1"
  else
    MSYS_NO_PATHCONV=1 docker exec "$MYSQL_CONTAINER" cat "/var/lib/mysql/$1"
  fi
}

ship_binlogs() {
  local oldest="" uuid first names active name target work full
  uuid="$(query 'SELECT @@server_uuid')"
  for full in $(fulls); do
    if [ "$(manifest_value "$full/manifest" server_uuid)" = "$uuid" ]; then
      oldest="$full"
      break
    fi
  done
  if [ -z "$oldest" ]; then
    log "No full backup of this server yet: binary logs wait for one"
    return 0
  fi
  first="$(manifest_value "$oldest/manifest" binlog_file)"
  mkdir -p "$BACKUP_DIR/binlog/$uuid"
  # Closes the log being written, so what was saved until now is in a file that can be copied.
  statement "FLUSH BINARY LOGS"
  names="$(query 'SHOW BINARY LOGS' | awk '{print $1}')"
  active="$(printf '%s\n' "$names" | tail -n 1)"
  for name in $names; do
    [ "$name" = "$active" ] && continue
    [[ "$name" < "$first" ]] && continue
    target="$BACKUP_DIR/binlog/$uuid/$name"
    [ -f "$target.sha256" ] && continue
    work="$BACKUP_DIR/.work/$name"
    read_binlog "$name" | gzip -6 | seal "$work.gz.enc"
    mv "$work.gz.enc" "$target.gz.enc"
    mv "$work.gz.enc.key" "$target.gz.enc.key"
    echo "$(date +%s) $(checksum "$target.gz.enc")" >"$work.sha256"
    mv "$work.sha256" "$target.sha256"
    log "Binary log $name copied"
  done
}

case "${1:-}" in
  full) take_full ;;
  binlogs) ship_binlogs ;;
  *) fail "say what to copy: backup.sh full | backup.sh binlogs" ;;
esac
