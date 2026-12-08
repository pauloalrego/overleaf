#!/usr/bin/env bash
# TEST ONLY: runs deploy/docker-compose.yml with test values, optionally with
# a throwaway Keycloak, under the compose project "overleaf-deploy-test".
#
# Usage (from anywhere):
#   deploy/test/keycloak-test.sh up        # Overleaf + MongoDB + Redis + Keycloak (OIDC on)
#   deploy/test/keycloak-test.sh up-plain  # Overleaf + MongoDB + Redis only (OIDC off)
#   deploy/test/keycloak-test.sh ps|logs|config
#   deploy/test/keycloak-test.sh down      # stop, keep volumes
#   deploy/test/keycloak-test.sh destroy   # stop and delete the test volumes
#   deploy/test/keycloak-test.sh <any docker compose args...>
#
# The Keycloak certificate (SAN DNS:keycloak.test) is generated at run time in
# $KEYCLOAK_CERT_DIR (default: a directory under ${TMPDIR:-/tmp}), never in
# the repository. For a real browser add "127.0.0.1 keycloak.test" to
# /etc/hosts and trust or accept the certificate.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd "$HERE/.." && pwd)"
PROJECT="${COMPOSE_PROJECT_NAME:-overleaf-deploy-test}"
export KEYCLOAK_CERT_DIR="${KEYCLOAK_CERT_DIR:-${TMPDIR:-/tmp}/overleaf-deploy-test-certs}"

ensure_cert() {
  mkdir -p "$KEYCLOAK_CERT_DIR"
  if [[ ! -s "$KEYCLOAK_CERT_DIR/cert.pem" ]]; then
    echo "generating test certificate for keycloak.test in $KEYCLOAK_CERT_DIR"
    openssl req -x509 -newkey rsa:2048 -nodes -days 30 \
      -keyout "$KEYCLOAK_CERT_DIR/key.pem" -out "$KEYCLOAK_CERT_DIR/cert.pem" \
      -subj "/CN=keycloak.test" \
      -addext "subjectAltName=DNS:keycloak.test,DNS:localhost,IP:127.0.0.1" 2>/dev/null
    # Keycloak runs as uid 1000 in its container and must read the key.
    chmod 644 "$KEYCLOAK_CERT_DIR/key.pem" "$KEYCLOAK_CERT_DIR/cert.pem"
  fi
}

plain() {
  docker compose -p "$PROJECT" --project-directory "$DEPLOY_DIR" \
    --env-file "$HERE/test.env" \
    -f "$DEPLOY_DIR/docker-compose.yml" "$@"
}

with_keycloak() {
  ensure_cert
  docker compose -p "$PROJECT" --project-directory "$DEPLOY_DIR" \
    --env-file "$HERE/test.env" --env-file "$HERE/keycloak.env" \
    -f "$DEPLOY_DIR/docker-compose.yml" \
    -f "$HERE/docker-compose.keycloak.yml" "$@"
}

cmd="${1:-up}"
case "$cmd" in
  up) shift || true; with_keycloak up -d --wait --wait-timeout 600 "$@" ;;
  up-plain) shift; plain up -d --wait --wait-timeout 600 "$@" ;;
  down) shift; with_keycloak down --remove-orphans "$@" ;;
  destroy)
    shift
    with_keycloak down --remove-orphans --volumes "$@"
    rm -rf "$KEYCLOAK_CERT_DIR"
    ;;
  *) with_keycloak "$@" ;;
esac
