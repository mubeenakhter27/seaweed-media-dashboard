#!/bin/sh
set -e
if [ -n "$DOMAIN" ]; then
  if [ -z "$ACME_EMAIL" ]; then
    echo "DOMAIN is set but ACME_EMAIL is empty. Set ACME_EMAIL in .env for Let's Encrypt."
    exit 1
  fi
  echo "Caddy auto-HTTPS for ${DOMAIN} (Let's Encrypt)"
  exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
fi
echo "DOMAIN is empty — HTTP only on port 80 (set DOMAIN and ACME_EMAIL in .env for SSL)"
exec caddy run --config /etc/caddy/Caddyfile.http --adapter caddyfile
