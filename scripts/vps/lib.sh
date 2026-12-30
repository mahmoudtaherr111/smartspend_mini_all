#!/usr/bin/env bash
# What backup.sh, restore.sh, watch.sh and ops-loop.sh share. They run in two places: in the `ops` container, where
# DB_HOST is set and MySQL is reached over the network, and on the host, where they go through `docker exec`.

PROJECT_ROOT="${PROJECT_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd || echo /)}"

# On the host the settings are in .env. Only the ones these scripts read are taken, and what is already set wins.
if { [ -z "${DB_HOST:-}" ] || [ -n "${ENV_FILE:-}" ]; } && [ -f "${ENV_FILE:-$PROJECT_ROOT/.env}" ]; then
  while IFS='=' read -r key value || [ -n "$key" ]; do
    key="${key//[$' \r']/}"
    case "$key" in
      MYSQL_DATABASE | MYSQL_ROOT_PASSWORD | BACKUP_DIR | BACKUP_REMOTE | BACKUP_PRIVATE_KEY_FILE | BACKUP_PUBLIC_KEY_FILE | SMARTSPEND_DOMAIN | SMARTSPEND_IMAGE | SMARTSPEND_IMAGE_TAG | DEPLOY_STATE_FILE) ;;
      *) continue ;;
    esac
    [ -n "${!key:-}" ] && continue
    value="${value%$'\r'}"
    value="${value%\"}" && value="${value#\"}"
    value="${value%\'}" && value="${value#\'}"
    export "$key=$value"
  done <"${ENV_FILE:-$PROJECT_ROOT/.env}"
fi

DB_NAME="${MYSQL_DATABASE:-smartspend}"
MYSQL_CONTAINER="${MYSQL_CONTAINER:-smartspend-mysql}"
APP_CONTAINER="${APP_CONTAINER:-smartspend-app}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/smartspend}"
DEPLOY_STATE_FILE="${DEPLOY_STATE_FILE:-$PROJECT_ROOT/.deploy-state}"
export MYSQL_PWD="${MYSQL_PWD:-${MYSQL_ROOT_PASSWORD:-}}"

log() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }
fail() {
  echo "ERROR: $*" >&2
  exit 1
}

require() {
  local missing=() name
  for name in "$@"; do
    [ -n "${!name:-}" ] || missing+=("$name")
  done
  [ ${#missing[@]} -eq 0 ] || fail "set ${missing[*]} (docs/guides/deploy.md, \"Backups\")"
}

run_mysql() {
  if [ -n "${DB_HOST:-}" ]; then
    mysql -h "$DB_HOST" -uroot --connect-timeout=10 --default-character-set=utf8mb4 "$@"
  else
    docker exec -i -e MYSQL_PWD "$MYSQL_CONTAINER" mysql -uroot --default-character-set=utf8mb4 "$@"
  fi
}

run_mysqldump() {
  if [ -n "${DB_HOST:-}" ]; then
    mysqldump -h "$DB_HOST" -uroot "$@"
  else
    # No -i: a dump reads nothing, and an open standard input would hold the command.
    docker exec -e MYSQL_PWD "$MYSQL_CONTAINER" mysqldump -uroot "$@"
  fi
}

# Runs a statement given as an argument, however long: it goes in on standard input.
statement() { printf '%s;\n' "$1" | run_mysql "${@:2}"; }

# One value or one column, without headings.
query() { statement "$1" -N -B | tr -d '\r'; }

# "count.<table>=<rows>" for every table of a database.
table_counts() {
  local database="$1" table sql=""
  for table in $(query "SELECT table_name FROM information_schema.tables WHERE table_schema = '$database' AND table_type = 'BASE TABLE' ORDER BY table_name"); do
    sql="${sql:+$sql UNION ALL }SELECT 'count.$table', COUNT(*) FROM \`$database\`.\`$table\`"
  done
  [ -z "$sql" ] || query "$sql" | tr '\t' '='
}

# The migrations this database went through, wholly or in part, that the release before them cannot work beside
# (db/app-stop.ts), one name a line.
app_stops() {
  local journal
  journal="$(query "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$DB_NAME' AND table_name = '__drizzle_migrations'")"
  [ "$journal" = 0 ] ||
    query "SELECT SUBSTRING(hash, 13) FROM \`$DB_NAME\`.__drizzle_migrations WHERE hash LIKE 'app-stopped:%'"
}

# seal <file>: encrypts standard input into <file>, with a key of its own that only the private key can open. The
# server holds the public key alone, so it cannot read back what it sealed.
seal() {
  local target="$1" key
  key="$(openssl rand -hex 32)"
  printf '%s' "$key" | openssl pkeyutl -encrypt -pubin -inkey "$BACKUP_PUBLIC_KEY_FILE" \
    -pkeyopt rsa_padding_mode:oaep -out "$target.key"
  SEAL_KEY="$key" openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:SEAL_KEY -out "$target"
}

# unseal <file>: the plain bytes of a sealed file, on standard output.
unseal() {
  local key
  key="$(openssl pkeyutl -decrypt -inkey "$BACKUP_PRIVATE_KEY_FILE" -pkeyopt rsa_padding_mode:oaep -in "$1.key")" ||
    fail "the private key does not open $1"
  SEAL_KEY="$key" openssl enc -d -aes-256-cbc -pbkdf2 -pass env:SEAL_KEY -in "$1"
}

checksum() { sha256sum "$1" | awk '{print $1}'; }

# manifest_value <manifest> <name>
manifest_value() { sed -n "s/^$2=//p" "$1" | head -n 1; }

# send <message>: to the webhook that rings. The text goes on standard input, so it arrives as written.
send() {
  printf '{"text":"SmartSpend: %s"}' "$1" |
    curl -fsS -m 10 -H 'content-type: application/json; charset=utf-8' --data-binary @- "$ALERT_WEBHOOK_URL" >/dev/null
}

# ring <name> <message>: sends it, at most once an hour for one name. The hour of quiet starts only once the message
# was taken.
ring() {
  local notes="$BACKUP_DIR/.work/watch" now last
  mkdir -p "$notes"
  now="$(date +%s)"
  log "ALERT $1: $2"
  last="$(cat "$notes/$1" 2>/dev/null || echo 0)"
  [ $((now - last)) -lt 3600 ] && return 0
  if send "$2"; then
    echo "$now" >"$notes/$1"
  fi
}

# Splits an image reference into repository and optional tag (handles registries with host:port).
image_repo() {
  local ref="$1" last="${1##*/}"
  if [[ "$last" == *:* ]]; then
    printf '%s' "${ref%:*}"
  else
    printf '%s' "$ref"
  fi
}

image_tag() {
  local ref="$1" last="${1##*/}"
  if [[ "$last" == *:* ]]; then
    printf '%s' "${ref##*:}"
  else
    printf '%s' ""
  fi
}

running_app_image() {
  docker inspect --format '{{.Config.Image}}' "${APP_CONTAINER}" 2>/dev/null | tr -d '\r' || true
}

deploy_state_get() {
  [ -f "${DEPLOY_STATE_FILE}" ] || return 0
  manifest_value "${DEPLOY_STATE_FILE}" "$1" | tr -d '\r'
}

deploy_state_save() {
  local active="$1" prev="$2" dir tmp
  dir="$(dirname "${DEPLOY_STATE_FILE}")"
  mkdir -p "$dir"
  tmp="${DEPLOY_STATE_FILE}.tmp.$$"
  {
    printf 'ACTIVE_IMAGE=%s\n' "$active"
    printf 'PREV_IMAGE=%s\n' "$prev"
    printf 'UPDATED_AT=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } >"$tmp"
  mv "$tmp" "${DEPLOY_STATE_FILE}"
}
