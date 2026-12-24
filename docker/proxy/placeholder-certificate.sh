#!/usr/bin/env bash
# A self-signed certificate for the proxy's first start: it cannot listen without one, and Let's Encrypt cannot
# reach it until it listens. certificate.sh replaces it with the real one.
set -euo pipefail
[ -f /certs/fullchain.pem ] && exit 0
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=${SMARTSPEND_DOMAIN}" \
  -keyout /certs/privkey.pem -out /certs/fullchain.pem
