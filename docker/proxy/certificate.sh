#!/bin/sh
# Run by the nginx image before nginx starts (/docker-entrypoint.d). Puts the issued certificate where the
# configuration reads it, now and whenever certbot writes a newer one, and tells nginx to load it.
live="${LETSENCRYPT_LIVE_DIR:-/etc/letsencrypt/live}/${SMARTSPEND_DOMAIN}"
certs="${PROXY_CERT_DIR:-/etc/nginx/certs}"

# Succeeds only when a newer certificate was put in place.
take() {
  [ -f "$live/fullchain.pem" ] && [ -f "$live/privkey.pem" ] || return 1
  cmp -s "$live/fullchain.pem" "$certs/fullchain.pem" && return 1
  cp "$live/privkey.pem" "$certs/privkey.pem" && cp "$live/fullchain.pem" "$certs/fullchain.pem"
}

take || true
[ "${1:-}" = "once" ] && exit 0
( while sleep 60; do if take; then nginx -s reload; fi; done ) &
