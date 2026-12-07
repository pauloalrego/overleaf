#!/usr/bin/env bash
# Starts a throwaway Keycloak (https on 127.0.0.1:8443) with the test realm.
# TEST ONLY: self-signed certificate, fixed test credentials.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
CERT_DIR="${CERT_DIR:-$(mktemp -d)}"
openssl req -x509 -newkey rsa:2048 -nodes -days 30 \
  -keyout "$CERT_DIR/key.pem" -out "$CERT_DIR/cert.pem" \
  -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1,DNS:localhost" 2>/dev/null
chmod 644 "$CERT_DIR/key.pem"
docker rm -f oidc-test-keycloak >/dev/null 2>&1 || true
docker run -d --name oidc-test-keycloak -p 8443:8443 \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin \
  -e KC_HOSTNAME=https://127.0.0.1:8443 \
  -e KC_HTTPS_CERTIFICATE_FILE=/certs/cert.pem \
  -e KC_HTTPS_CERTIFICATE_KEY_FILE=/certs/key.pem \
  -v "$CERT_DIR:/certs:ro" \
  -v "$HERE/realm-overleaf.json:/opt/keycloak/data/import/realm-overleaf.json:ro" \
  quay.io/keycloak/keycloak:26.0 start-dev --import-realm
echo "waiting for https://127.0.0.1:8443/realms/overleaf ..."
for _ in $(seq 1 90); do
  if curl -ksf https://127.0.0.1:8443/realms/overleaf/.well-known/openid-configuration >/dev/null; then
    echo ready; exit 0
  fi
  sleep 2
done
echo "keycloak did not become ready" >&2; docker logs oidc-test-keycloak | tail -20; exit 1
