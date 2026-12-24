#!/bin/sh
# Runs in the `backup-offsite` container (rclone's image has sh, not bash). Every minute it copies BACKUP_DIR to
# BACKUP_REMOTE, compares what arrived, writes what is really there into status/offsite for watch.sh, and prunes
# copies older than BACKUP_KEEP_DAYS. `offsite.sh once` does one pass.
set -u
: "${BACKUP_DIR:?}" "${BACKUP_REMOTE:?set BACKUP_REMOTE, such as offsite:bucket/smartspend}"
keep="${BACKUP_KEEP_DAYS:-30}"

# The files under one folder of the remote that match a name, as "time path", oldest first.
listed() {
  rclone lsf -R --files-only --format tp --separator ' ' "--filter=+ $2" "--filter=- **" "$BACKUP_REMOTE/$1" 2>/dev/null | sort
}

# Never the unfinished work, this server's own notes, or the reserve. The data goes first and what marks it whole
# last, so the remote never shows a copy that is not all there. Each file is compared with what arrived once: comparing
# reads it from start to end, and reading every copy each minute would keep the database's disk busy all day.
copy_off() {
  seen="$BACKUP_DIR/status/offsite.checked"
  touch "$seen"
  # Listed before copying: what appears meanwhile is the next pass's.
  (cd "$BACKUP_DIR" && find full binlog -type f 2>/dev/null) | sort >"$seen.now"
  grep -vxF -f "$seen" "$seen.now" >"$seen.new"
  rclone copy "$BACKUP_DIR" "$BACKUP_REMOTE" --immutable "--filter=- /.work/**" "--filter=- /status/**" \
    "--filter=- /disk.reserve" "--filter=- manifest" "--filter=- *.sha256" &&
    rclone copy "$BACKUP_DIR" "$BACKUP_REMOTE" --immutable "--filter=- /.work/**" "--filter=+ manifest" \
      "--filter=+ *.sha256" "--filter=- **" &&
    { [ ! -s "$seen.new" ] || rclone check "$BACKUP_DIR" "$BACKUP_REMOTE" --one-way --files-from "$seen.new"; } &&
    mv "$seen.now" "$seen"
}

once() {
  mkdir -p "$BACKUP_DIR/status"
  copy_off || return 1

  full_epoch=0
  full="$(listed full manifest | tail -n 1 | cut -d ' ' -f 3-)"
  if [ -n "$full" ]; then
    full_epoch="$(rclone cat "$BACKUP_REMOTE/full/$full" | sed -n 's/^created_epoch=//p')"
  fi
  binlog_epoch=0
  binlog="$(listed binlog '*.sha256' | tail -n 1 | cut -d ' ' -f 3-)"
  if [ -n "$binlog" ]; then
    binlog_epoch="$(rclone cat "$BACKUP_REMOTE/binlog/$binlog" | cut -d ' ' -f 1)"
  fi
  printf 'checked_epoch=%s\nfull_epoch=%s\nbinlog_epoch=%s\n' "$(date +%s)" "${full_epoch:-0}" "${binlog_epoch:-0}" \
    >"$BACKUP_DIR/status/offsite.tmp"
  mv "$BACKUP_DIR/status/offsite.tmp" "$BACKUP_DIR/status/offsite"

  # Old copies go only while new ones are arriving: a backup that stopped must not eat the ones there are.
  if [ "$(($(date +%s) - ${full_epoch:-0}))" -lt 172800 ]; then
    rclone delete "$BACKUP_REMOTE" --min-age "${keep}d" || return 1
  fi
}

if [ "${1:-}" = "once" ]; then
  once
  exit $?
fi
while :; do
  once || echo "The copy off the server failed; trying again in a minute" >&2
  sleep 60
done
