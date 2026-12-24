#!/bin/sh
# Issues the certificate for SMARTSPEND_DOMAIN through the proxy's webroot, then renews it. A failed issue is tried
# again every twenty minutes, inside Let's Encrypt's limit of five failures an hour.
trap exit TERM
while :; do
  if [ -f "/etc/letsencrypt/renewal/${SMARTSPEND_DOMAIN}.conf" ]; then
    certbot renew --webroot -w /var/www/certbot --quiet
    pause=12h
  elif certbot certonly --webroot -w /var/www/certbot -d "$SMARTSPEND_DOMAIN" --cert-name "$SMARTSPEND_DOMAIN" \
    --email "$CERT_EMAIL" --agree-tos --non-interactive; then
    pause=12h
  else
    pause=20m
  fi
  sleep "$pause" &
  wait $!
done
