#!/usr/bin/env bash
# Puts the database back from the copies, on the host:
#
#   restore.sh                              the newest full backup
#   restore.sh --until "2026-12-30 14:05:00" the full before that moment, then every change up to it (UTC)
#   restore.sh --backup <name>              a named full backup
#   restore.sh --from-remote ...            fetch from BACKUP_REMOTE first (a new machine)
#   restore.sh --drill ...                  load and check the copy, then drop it; nothing is stopped or switched
#   restore.sh --leave-stopped ...          do not start the app and the jobs again: another release will run on this copy
#   restore.sh --accept-fewer-rows ...      take a copy with fewer rows than were counted, after you checked why
#
# The copy is loaded into an empty database beside the live one while the app and the jobs are stopped, checked, and
# only then switched in, in one step. What was live is kept in <database>_before_<time> until you drop it.
# Needs BACKUP_PRIVATE_KEY_FILE, and mysqlbinlog for --until.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

APP_CONTAINERS="${APP_CONTAINERS-smartspend-app smartspend-worker smartspend-ops}"
HEALTH_ENDPOINT="${HEALTH_ENDPOINT:-http://127.0.0.1:3000/ready}"
MYSQLBINLOG="${MYSQLBINLOG:-mysqlbinlog}"

stamp="" until="" from_remote=false drill=false assume_yes=false accept_fewer=false leave_stopped=false
while [ $# -gt 0 ]; do
  case "$1" in
    --backup) stamp="${2:?--backup needs a name}" && shift 2 ;;
    --until) until="${2:?--until needs a time}" && shift 2 ;;
    --from-remote) from_remote=true && shift ;;
    --drill) drill=true && shift ;;
    --accept-fewer-rows) accept_fewer=true && shift ;;
    --leave-stopped) leave_stopped=true && shift ;;
    -y | --yes | -f | --force) assume_yes=true && shift ;;
    *) fail "unknown argument: $1" ;;
  esac
done

require BACKUP_PRIVATE_KEY_FILE MYSQL_PWD
[ -f "$BACKUP_PRIVATE_KEY_FILE" ] || fail "BACKUP_PRIVATE_KEY_FILE does not exist: $BACKUP_PRIVATE_KEY_FILE"
umask 077
mkdir -p "$BACKUP_DIR/.work" "$BACKUP_DIR/status"

until_epoch=""
if [ -n "$until" ]; then
  until_epoch="$(date -u -d "$until" +%s)" || fail "not a time: $until"
  command -v "$MYSQLBINLOG" >/dev/null 2>&1 ||
    fail "$MYSQLBINLOG is not installed: changes after the full backup cannot be replayed without it"
fi

# Only what this restore needs comes back: one full, and the binary logs from its place on.
if $from_remote; then
  require BACKUP_REMOTE
  if [ -z "$stamp" ]; then
    # Newest first; a full's name is when it began, and what counts is when it ended.
    for name in $(rclone lsf -R --files-only "--filter=+ */manifest" "--filter=- **" "$BACKUP_REMOTE/full" | sed 's|/manifest$||' | sort -r); do
      if [ -n "$until_epoch" ]; then
        ended="$(rclone cat "$BACKUP_REMOTE/full/$name/manifest" | sed -n 's/^created_epoch=//p')"
        [ -n "$ended" ] && [ "$ended" -le "$until_epoch" ] || continue
      fi
      stamp="$name"
      break
    done
    [ -n "$stamp" ] || fail "no whole full backup at $BACKUP_REMOTE${until:+ from before $until}"
  fi
  log "Fetching backup $stamp from $BACKUP_REMOTE"
  rclone copy "$BACKUP_REMOTE/full/$stamp" "$BACKUP_DIR/full/$stamp"
  if [ -n "$until" ] && [ -f "$BACKUP_DIR/full/$stamp/manifest" ]; then
    uuid="$(manifest_value "$BACKUP_DIR/full/$stamp/manifest" server_uuid)"
    first="$(manifest_value "$BACKUP_DIR/full/$stamp/manifest" binlog_file)"
    log "Fetching the changes since it"
    rclone lsf --files-only "$BACKUP_REMOTE/binlog/$uuid" | while read -r name; do
      [[ "${name%%.gz.enc*}" < "$first" && "${name%.sha256}" < "$first" ]] || printf '%s\n' "$name"
    done >"$BACKUP_DIR/.work/wanted"
    rclone copy --files-from "$BACKUP_DIR/.work/wanted" "$BACKUP_REMOTE/binlog/$uuid" "$BACKUP_DIR/binlog/$uuid"
    rm -f -- "${BACKUP_DIR:?}/.work/wanted"
  fi
fi

# The newest full that is marked whole, and was taken before the moment asked for.
if [ -z "$stamp" ]; then
  for manifest in "$BACKUP_DIR"/full/*/manifest; do
    [ -f "$manifest" ] || continue
    if [ -n "$until_epoch" ] && [ "$(manifest_value "$manifest" created_epoch)" -gt "$until_epoch" ]; then continue; fi
    stamp="$(basename "$(dirname "$manifest")")"
  done
  [ -n "$stamp" ] || fail "no whole full backup in $BACKUP_DIR/full${until:+ from before $until}"
fi
full="$BACKUP_DIR/full/$stamp"
manifest="$full/manifest"
[ -f "$manifest" ] || fail "$full has no manifest: it did not finish and is not a backup"

log "Checking full backup $stamp"
[ "$(checksum "$full/db.sql.gz.enc")" = "$(manifest_value "$manifest" sha256)" ] ||
  fail "checksum mismatch: the file is not the one that was written"
closing="$(unseal "$full/db.sql.gz.enc" | gzip -dc | tail -n 3)"
case "$closing" in
  *"-- Dump completed"*) ;;
  *) fail "the dump has no closing line: it did not finish" ;;
esac

# The binary logs that carry the data from the snapshot to the moment asked for, checked before anything is touched.
logs=()
if [ -n "$until" ]; then
  uuid="$(manifest_value "$manifest" server_uuid)"
  first="$(manifest_value "$manifest" binlog_file)"
  restored_at="$(cat "$BACKUP_DIR/status/restored_epoch" 2>/dev/null || echo 0)"
  if [ "$(manifest_value "$manifest" created_epoch)" -lt "$restored_at" ] && [ "$until_epoch" -gt "$restored_at" ]; then
    fail "the database was itself restored after this backup: name a moment before that restore"
  fi
  number=$((10#${first##*.}))
  reaches=0
  for mark in "$BACKUP_DIR/binlog/$uuid"/*.sha256; do
    [ -f "$mark" ] || continue
    name="$(basename "$mark" .sha256)"
    [[ "$name" < "$first" ]] && continue
    [ $((10#${name##*.})) -eq "$number" ] || fail "binary log number $number is missing from the copies"
    read -r taken sum <"$mark"
    [ "$(checksum "$BACKUP_DIR/binlog/$uuid/$name.gz.enc")" = "$sum" ] || fail "checksum mismatch in binary log $name"
    logs+=("$name")
    number=$((number + 1))
    reaches="$taken"
    [ "$taken" -ge "$until_epoch" ] && break
  done
  [ "$reaches" -ge "$until_epoch" ] ||
    fail "the copies reach only $(date -u -d "@$reaches" '+%Y-%m-%d %H:%M:%S') UTC, before $until"
fi

if ! $drill && ! $assume_yes; then
  read -p "Replace database '$DB_NAME' with backup $stamp${until:+ and the changes up to $until UTC}? (y/N): " -r answer
  [[ "$answer" =~ ^[Yy]$ ]] || { echo "Cancelled." && exit 0; }
fi

container_exists() { docker ps -a --format '{{.Names}}' | grep -qx "$1"; }

# Nothing may write while the database is replaced. When a step fails they stay stopped, because what the database
# holds then is not known; nginx tells the phone app the server is being worked on.
if ! $drill; then
  # On any way out, an ERROR line or a command that failed: set -e and `fail` both end here.
  trap 'status=$?; [ "$status" = 0 ] || echo "The restore stopped part way. The app and the jobs are stopped: once you know what the database holds, start them with: docker start $APP_CONTAINERS" >&2' EXIT
  for container in $APP_CONTAINERS; do
    if container_exists "$container"; then
      log "Stopping $container"
      docker stop --time 30 "$container" >/dev/null
    fi
  done
fi

target="${DB_NAME}_restore_$(date +%s)"
log "Loading into the empty database $target"
statement "CREATE DATABASE \`$target\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
if $drill; then trap 'statement "DROP DATABASE IF EXISTS \`$target\`"' EXIT; fi
unseal "$full/db.sql.gz.enc" | gzip -dc | run_mysql --init-command="SET SESSION sql_log_bin = 0" "$target"

# Every table the backup counted must be there with its rows (a few may have been deleted between count and dump).
restored="$(table_counts "$target")"
tables=0 rows=0
while IFS='=' read -r name expected; do
  table="${name#count.}"
  got="$(printf '%s\n' "$restored" | sed -n "s/^count\.$table=//p")"
  [ -n "$got" ] || fail "table $table is missing from the restored copy"
  slack=$((expected / 100 > 20 ? expected / 100 : 20))
  if [ "$got" -lt "$((expected - slack))" ]; then
    $accept_fewer || fail "table $table came back with $got rows, the backup counted $expected (--accept-fewer-rows takes it as it is)"
    log "Table $table has $got rows, the backup counted $expected: taken as it is"
  fi
  tables=$((tables + 1)) rows=$((rows + got))
done < <(grep '^count\.' "$manifest")
log "The copy is whole: $tables tables, $rows rows"

if [ -n "$until" ] && [ ${#logs[@]} -gt 0 ]; then
  replay="$(mktemp -d "$BACKUP_DIR/.work/replay.XXXXXX")"
  files=()
  for name in "${logs[@]}"; do
    unseal "$BACKUP_DIR/binlog/$uuid/$name.gz.enc" | gzip -dc >"$replay/$name"
    files+=("$replay/$name")
  done
  log "Replaying changes up to $until UTC"
  TZ=UTC "$MYSQLBINLOG" --disable-log-bin --start-position="$(manifest_value "$manifest" binlog_pos)" \
    --stop-datetime="$until" --rewrite-db="$(manifest_value "$manifest" database)->$target" --database="$target" \
    "${files[@]}" | run_mysql --binary-mode "$target"
  rm -rf -- "${replay:?}"
fi

if $drill; then
  log "Drill passed: backup $stamp restores${until:+ up to $until UTC}"
  exit 0
fi

# The switch: every live table moves aside and every restored one takes its place, in one statement.
[ "$(query "SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema IN ('$DB_NAME', '$target')")" = 0 ] ||
  fail "the database has triggers, which cannot move between databases: the restored copy is in $target"
old="${DB_NAME}_before_$(date +%s)"
statement "CREATE DATABASE \`$old\`; CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
moves=""
for table in $(query "SELECT table_name FROM information_schema.tables WHERE table_schema = '$DB_NAME' AND table_type = 'BASE TABLE'"); do
  moves="${moves:+$moves, }\`$DB_NAME\`.\`$table\` TO \`$old\`.\`$table\`"
done
for table in $(query "SELECT table_name FROM information_schema.tables WHERE table_schema = '$target' AND table_type = 'BASE TABLE'"); do
  moves="${moves:+$moves, }\`$target\`.\`$table\` TO \`$DB_NAME\`.\`$table\`"
done
statement "RENAME TABLE $moves"
[ "$(query "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$target'")" = 0 ] &&
  statement "DROP DATABASE \`$target\`"
date +%s >"$BACKUP_DIR/status/restored_epoch"
# The binary logs before the switch do not continue into this data: a new full starts the history again.
touch "$BACKUP_DIR/.work/full-now"
log "Switched. What was there before is in $old; drop it once you are sure: DROP DATABASE \`$old\`"

trap - EXIT
if $leave_stopped; then
  # The backups go on; the app and the jobs wait for the release that reads this copy.
  for container in $APP_CONTAINERS; do
    case "$container" in
      *-app | *-worker) ;;
      *) if container_exists "$container"; then docker start "$container" >/dev/null; fi ;;
    esac
  done
  log "Restore finished. The app and the jobs are stopped until a release is started"
  exit 0
fi
healthy=true
for container in $APP_CONTAINERS; do
  if container_exists "$container"; then docker start "$container" >/dev/null; fi
done
if [ -n "$APP_CONTAINERS" ] && container_exists "${APP_CONTAINERS%% *}"; then
  healthy=false
  for _ in $(seq 1 30); do
    sleep 2
    if curl -fsS -m 5 "$HEALTH_ENDPOINT" >/dev/null 2>&1; then
      healthy=true
      break
    fi
  done
fi
$healthy || fail "the app did not become ready: docker logs ${APP_CONTAINERS%% *}"
log "Restore finished"
