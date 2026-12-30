#!/usr/bin/env bash
# require-settings.sh <store run: true|false> NAME...
# A build for a store must not go out without the settings that switch its features on: a missing one stops it. A test
# build says what it goes without and goes on.
set -euo pipefail
store="$1"
shift
missing=()
for name in "$@"; do
  [ -n "$(printf '%s' "${!name:-}" | tr -d '[:space:]')" ] || missing+=("$name")
done
[ ${#missing[@]} -eq 0 ] && exit 0
if [ "$store" = "true" ]; then
  echo "::error::A store build needs these repository settings (docs/guides/deploy.md, \"Releases\"): ${missing[*]}"
  exit 1
fi
echo "::warning::This test build goes without: ${missing[*]}"
