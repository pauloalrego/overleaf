#!/usr/bin/env bash
# Builds the Overleaf images of this repository for deploy/docker-compose.yml.
#
#   1. base image  (server-ce/Dockerfile-base: phusion + Node + TeX Live)
#   2. app image   (server-ce/Dockerfile: all Overleaf services, built from
#                   this checkout, including the oidc-login module)
#
# Both Dockerfiles are upstream's, used unchanged. The app build uses the
# repository root as context; server-ce/Dockerfile.dockerignore filters it, so
# nothing is copied into the repository root (unlike server-ce/Makefile).
#
# Usage: deploy/build.sh [options]
#   --base auto|build|skip  auto (default): build the base only if the tag is
#                           missing locally; build: always rebuild it (picks up
#                           OS/TeX Live updates); skip: never build it.
#   --texlive-mirror URL    CTAN tlnet mirror for the base build, e.g.
#                           https://ctan.crest.fr/tex-archive/systems/texlive/tlnet
#   --platform PLATFORM     e.g. linux/amd64 (default: the Docker host's)
#   --no-cache              build without the layer cache
#   -h, --help              this help
#
# Image tags: OVERLEAF_BASE_IMAGE and OVERLEAF_IMAGE from the environment,
# else from deploy/.env, else overleaf-custom/overleaf-base:latest and
# overleaf-custom/overleaf:latest (the defaults of docker-compose.yml).
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$DEPLOY_DIR/.." && pwd)"

usage() { sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d; s/^# \{0,1\}//'; }

# Reads KEY=value from deploy/.env without executing the file.
from_env_file() {
  local key="$1" file="$DEPLOY_DIR/.env"
  [[ -f "$file" ]] || return 0
  sed -n "s/^[[:space:]]*${key}=//p" "$file" | tail -n 1 | sed 's/^"\(.*\)"$/\1/; s/^'"'"'\(.*\)'"'"'$/\1/'
}

BASE_MODE=auto
TEXLIVE_MIRROR="${TEXLIVE_MIRROR:-}"
PLATFORM=""
NO_CACHE=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) BASE_MODE="${2:?--base needs a value}"; shift 2 ;;
    --texlive-mirror) TEXLIVE_MIRROR="${2:?--texlive-mirror needs a URL}"; shift 2 ;;
    --platform) PLATFORM="${2:?--platform needs a value}"; shift 2 ;;
    --no-cache) NO_CACHE=(--no-cache); shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done
case "$BASE_MODE" in auto|build|skip) ;; *) echo "--base must be auto, build or skip" >&2; exit 2 ;; esac

BASE_IMAGE="${OVERLEAF_BASE_IMAGE:-$(from_env_file OVERLEAF_BASE_IMAGE)}"
BASE_IMAGE="${BASE_IMAGE:-overleaf-custom/overleaf-base:latest}"
APP_IMAGE="${OVERLEAF_IMAGE:-$(from_env_file OVERLEAF_IMAGE)}"
APP_IMAGE="${APP_IMAGE:-overleaf-custom/overleaf:latest}"

PLATFORM_ARGS=()
[[ -n "$PLATFORM" ]] && PLATFORM_ARGS=(--platform "$PLATFORM")

REVISION="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
if [[ -n "$(git -C "$REPO_ROOT" status --porcelain --untracked-files=no 2>/dev/null)" ]]; then
  REVISION="${REVISION}-dirty"
  echo "warning: the working tree has uncommitted changes; they are built into the image" >&2
fi
CREATED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

if [[ ! -f "$REPO_ROOT/server-ce/Dockerfile.dockerignore" ]]; then
  echo "error: server-ce/Dockerfile.dockerignore is missing; refusing to send the whole repository as build context" >&2
  exit 1
fi

export DOCKER_BUILDKIT=1

build_base() {
  echo "==> building base image $BASE_IMAGE"
  local mirror_args=()
  [[ -n "$TEXLIVE_MIRROR" ]] && mirror_args=(--build-arg "TEXLIVE_MIRROR=$TEXLIVE_MIRROR")
  # Dockerfile-base copies nothing, so its context can be any small directory.
  docker build \
    ${PLATFORM_ARGS[@]+"${PLATFORM_ARGS[@]}"} ${NO_CACHE[@]+"${NO_CACHE[@]}"} ${mirror_args[@]+"${mirror_args[@]}"} \
    --pull \
    --file "$REPO_ROOT/server-ce/Dockerfile-base" \
    --label "org.opencontainers.image.created=$CREATED" \
    --tag "$BASE_IMAGE" \
    "$REPO_ROOT/server-ce"
}

case "$BASE_MODE" in
  build) build_base ;;
  auto)
    if docker image inspect "$BASE_IMAGE" >/dev/null 2>&1; then
      echo "==> reusing local base image $BASE_IMAGE (use --base build to refresh it)"
    else
      build_base
    fi
    ;;
  skip) echo "==> not building the base image; using $BASE_IMAGE as is" ;;
esac

echo "==> building application image $APP_IMAGE (revision $REVISION)"
docker build \
  ${PLATFORM_ARGS[@]+"${PLATFORM_ARGS[@]}"} ${NO_CACHE[@]+"${NO_CACHE[@]}"} \
  --file "$REPO_ROOT/server-ce/Dockerfile" \
  --build-arg "OVERLEAF_BASE_TAG=$BASE_IMAGE" \
  --label "org.opencontainers.image.revision=$REVISION" \
  --label "org.opencontainers.image.created=$CREATED" \
  --label "org.opencontainers.image.title=Overleaf Community Edition (custom build)" \
  --tag "$APP_IMAGE" \
  "$REPO_ROOT"

echo "==> done: $APP_IMAGE"
docker image ls "$APP_IMAGE"
