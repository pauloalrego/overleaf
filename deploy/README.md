# Deploying this Overleaf fork with Docker Compose

Production-minded deployment of this repository's Overleaf Community Edition
(including the provider-neutral OIDC login module, `services/web/modules/oidc-login`)
with MongoDB and Redis. The identity provider is not part of it: any
standards-compliant OIDC provider works through the `OIDC_*` variables.

| File | Purpose |
| --- | --- |
| `docker-compose.yml` | `overleaf`, `mongo`, `redis` services, volumes, networks, healthchecks |
| `.env.example` | Every supported variable, grouped and commented. Copy to `.env` |
| `build.sh` | Builds the base and the application image from this checkout |
| `mongo/init-replica-set.js` | MongoDB healthcheck that also initiates the replica set |
| `../server-ce/Dockerfile.dockerignore` | Build-context filter used by `build.sh` and `docker compose build` |
| `test/` | Test-only Keycloak override, test env files and a smoke test (see [Testing](#testing-with-keycloak)) |

## Architecture

```
            TLS reverse proxy (yours: nginx, Caddy, Traefik, ...)
                         |  http, 127.0.0.1:8080 by default
  +----------------------v---------------------------+   network "frontend"
  | overleaf (one container, phusion/baseimage)      |   (published port,
  |  /sbin/my_init (PID 1) -> runit services:        |    outgoing traffic to
  |   nginx :80 -> web :4000, real-time :3026 (ws),  |    the IdP and SMTP)
  |   clsi (LaTeX compiles, TeX Live inside), web-api |
  |   docstore, document-updater, filestore,         |
  |   project-history, history-v1, chat,             |
  |   notifications, cron jobs                       |
  |  volume overleaf-data -> /var/lib/overleaf       |
  +-----------+---------------------------+----------+
              |  network "backend" (internal: no ports, no internet)
     +--------v---------+        +--------v---------+
     | mongo (8.0)      |        | redis (7.4)      |
     | replica set      |        | AOF persistence  |
     | "overleaf"       |        | queues, sessions,|
     | users, projects, |        | real-time state  |
     | docs, history    |        |                  |
     | mongo-data,      |        | redis-data       |
     | mongo-config     |        |                  |
     +------------------+        +------------------+
```

- **overleaf** is upstream's all-in-one Community Edition image, built from this
  checkout. Compiles run inside this container (no sandboxed/sibling compiles:
  those are Server Pro features). PID 1 is phusion's `my_init`, so Docker's
  `init` is off.
- **mongo** stores all persistent metadata and documents. Overleaf requires a
  replica set; `mongo/init-replica-set.js` initiates it on first boot and is the
  healthcheck (healthy = writable primary).
- **redis** holds sessions, real-time state and queued document/history updates.
  Append-only persistence is on; never configure an eviction policy.
- Only `overleaf` publishes a port, and by default only on `127.0.0.1`.

### Volumes

| Volume | Mounted at | Contents | Back up? |
| --- | --- | --- | --- |
| `overleaf-data` | `/var/lib/overleaf` (overleaf) | project files, history blobs, uploads, compile cache/output | yes |
| `mongo-data` | `/data/db` (mongo) | the database | yes (via `mongodump`) |
| `mongo-config` | `/data/configdb` (mongo) | MongoDB config metadata | with the database |
| `redis-data` | `/data` (redis) | AOF/RDB of Redis | optional, see below |

Named volumes are prefixed with the compose project name (default `overleaf_`).

### Hardening applied (and not applied)

Applied: no published database ports and an internal-only backend network;
Overleaf bound to localhost by default; `no-new-privileges` on all three
containers; required secrets enforced by compose (`${VAR:?}`); json-file log
rotation; healthchecks with `depends_on: condition: service_healthy`;
`restart: unless-stopped`; `stop_grace_period: 60s` so the services can flush
document updates on shutdown.

Not applied: `read_only` and `cap_drop` on the Overleaf container. Its startup
scripts write to `/etc` (generated secrets in `/etc/container_environment`,
`/etc/hosts`, the nginx config) and switch users (`setuser`, nginx, cron), so a
read-only root or a dropped capability set breaks it. They are also left off
MongoDB and Redis, whose entrypoints `chown` their data directories and drop
privileges at start.

## Requirements

- Docker Engine with Compose v2 (tested with Docker 29.5 / Compose 5.1).
- **Build host: at least 8 GB of RAM available to Docker** (see
  [Build](#build)). Runtime: about 2 GB for small instances, more for heavy
  compiles.
- On x86-64, MongoDB 8 needs a CPU with AVX.
- A TLS-terminating reverse proxy and a DNS name for production.

## Build

```
cd deploy
./build.sh                       # base (if missing) + application image
./build.sh --base build          # also rebuild the base (OS and TeX Live updates)
./build.sh --texlive-mirror https://ctan.crest.fr/tex-archive/systems/texlive/tlnet
./build.sh --platform linux/amd64
```

`build.sh` builds two images from upstream's unchanged Dockerfiles:

1. the base image from `server-ce/Dockerfile-base` (Ubuntu via phusion/baseimage,
   Node.js, TeX Live `scheme-basic`), tag `OVERLEAF_BASE_IMAGE`;
2. the application image from `server-ce/Dockerfile` with the repository root as
   build context, tag `OVERLEAF_IMAGE`.

Tags default to `overleaf-custom/overleaf-base:latest` and
`overleaf-custom/overleaf:latest`, or are read from `deploy/.env` / the
environment, so `build.sh` and `docker compose` agree. `docker compose build`
works too once the base image exists locally.

Why the base is built locally instead of pulled: the published
`sharelatex/sharelatex-base` tags are amd64-only and older than this source tree
(`latest` dates from 2023; the newest tag predates this tree's Node.js 24
requirement). Building it takes about 2 minutes and 1.1 GB.

**Dockerfile decision.** There is no `deploy/Dockerfile`: a copy of
`server-ce/Dockerfile` would drift from upstream on every merge, and a wrapper
cannot add anything the upstream file does not already do, so compose and
`build.sh` point at `server-ce/Dockerfile` directly. The only addition is
`server-ce/Dockerfile.dockerignore`, which BuildKit uses automatically for that
Dockerfile, so nothing has to be copied into the repository root (upstream's
`server-ce/Makefile` copies a `.dockerignore` there) and local artefacts
(`.git`, `.yarn/cache`, `node_modules`, `services/web/public` builds, generated
parsers, `.env` files, `deploy/`, notes) never reach the image. The context sent
is about 75 MB.

**Memory.** The application build runs `yarn install` and a production webpack
build of the editor inside the build container. On a Docker Desktop VM with
4 GB of RAM (8 CPUs) the build was killed by the kernel (`cannot allocate
memory`) during webpack (and once already during `yarn install`); upstream's
Dockerfile offers no knob to reduce this. Build on a machine with 8 GB or more
for Docker, then either run it there or move the image (`docker save | ssh host
docker load`, or push to a private registry). The image architecture follows the
build host: an image built on Apple Silicon (arm64) does not run on an x86-64
server; build on the server, or use `--platform linux/amd64` (slow under
emulation).

### More TeX Live packages

The base contains TeX Live `scheme-basic` plus `latexmk`, `texcount`,
`synctex`, `etoolbox` and `xetex`; many documents need more. Extend the
application image (not verified as part of this deployment):

```dockerfile
# deploy/Dockerfile.texlive (example)
ARG OVERLEAF_IMAGE=overleaf-custom/overleaf:latest
FROM ${OVERLEAF_IMAGE}
# scheme-full is ~5 GB; pick collections instead if size matters, e.g.
# tlmgr install collection-latexextra collection-fontsrecommended
RUN tlmgr update --self && tlmgr install scheme-full && tlmgr path add
```

```
docker build -f Dockerfile.texlive -t overleaf-custom/overleaf:full .
# then set OVERLEAF_IMAGE=overleaf-custom/overleaf:full in .env
```

`tlmgr` installs from the current TeX Live release, so rebuild the base
(`./build.sh --base build`) when a new TeX Live year is out. Packages installed
with `tlmgr` inside a running container are lost when it is re-created.

## First run

```
cd deploy
cp .env.example .env && chmod 600 .env
# set OVERLEAF_SITE_URL and generate the two secrets:
openssl rand -base64 32   # -> OVERLEAF_SESSION_SECRET
openssl rand -base64 32   # -> OVERLEAF_INVITE_TOKEN_SECRET
./build.sh
docker compose up -d --wait
docker compose ps          # all three "healthy"
```

The first start runs the database migrations; `--wait` returns when the
healthchecks pass (allow a few minutes on the first boot).

### Create the first admin before exposing the site

While no admin exists, `/launchpad` lets **anyone who can reach it** create
one. Do this while the site is only reachable on `127.0.0.1` (the default bind;
use an SSH tunnel such as `ssh -L 8080:127.0.0.1:8080 server` from your
workstation), and only then enable the public reverse proxy.

- **Launchpad** (works with or without OIDC): open
  `http://127.0.0.1:8080/launchpad`, enter email and password. The password must
  not contain parts of the email address.
- **Script** (prints a "set password" link; the link only works while OIDC is
  off, because OIDC blocks the password-set page):

  ```
  docker compose exec overleaf /bin/bash -c \
    "cd /overleaf/services/web && node modules/server-ce-scripts/scripts/create-user.mjs --admin --email=admin@example.com"
  ```

With OIDC on, local admins sign in at `/login/legacy`, which exists only with
`OIDC_ENABLE_LEGACY_LOGIN=true`. Restrict that path to trusted IPs at the proxy.

## OIDC login

Set the `OIDC_*` block of `.env` (all variables are documented there) and run
`docker compose up -d`. The full description of the flow, the security
caveats (read them before opening the instance to users) and provider guides
for Authentik and Keycloak are in
[`services/web/modules/oidc-login/README.md`](../services/web/modules/oidc-login/README.md).
The essentials for a container deployment:

- Redirect URI to register at the provider: `<OVERLEAF_SITE_URL>/auth/oidc/callback`.
- `OIDC_ISSUER` must be `https` and reachable **from inside the container** under
  the same URL the browser uses. An internal `http://idp:9000` URL is refused.
- Private CA: mount the CA bundle (commented volume in `docker-compose.yml`) and
  set `NODE_EXTRA_CA_CERTS=/etc/overleaf/ca/ca.pem`. Never use
  `NODE_TLS_REJECT_UNAUTHORIZED=0` in production.
- `OIDC_ENABLE_LEGACY_LOGIN=true` keeps the emergency password login for local
  admins at `/login/legacy`.

## Reverse proxy

Overleaf listens on plain http (container port 80, host
`${OVERLEAF_BIND:-127.0.0.1}:${OVERLEAF_PORT:-8080}`). The proxy must pass
`Host`, `X-Forwarded-For`, `X-Forwarded-Proto` and WebSocket upgrades
(`/socket.io`), allow 50 MB uploads and long requests. With https set
`OVERLEAF_SITE_URL=https://...` and `OVERLEAF_SECURE_COOKIE=true`. To see real
client IPs in Overleaf, add the proxy's address as seen by the container to
`OVERLEAF_TRUSTED_PROXY_IPS` (keep `loopback`).

nginx (example, not verified here):

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

server {
    listen 443 ssl;
    http2 on;
    server_name overleaf.example.com;
    ssl_certificate     /etc/ssl/overleaf/fullchain.pem;
    ssl_certificate_key /etc/ssl/overleaf/privkey.pem;

    client_max_body_size 50m;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 10m;
    proxy_send_timeout 10m;

    # emergency admin login: trusted networks only
    location = /login/legacy {
        allow 192.0.2.0/24;
        deny all;
        proxy_pass http://127.0.0.1:8080;
    }
    location / {
        proxy_pass http://127.0.0.1:8080;
    }
}
```

Caddy (example, not verified here; Caddy sets the `X-Forwarded-*` headers and
handles WebSockets by itself):

```caddyfile
overleaf.example.com {
    request_body {
        max_size 50MB
    }
    @legacy_untrusted {
        path /login/legacy
        not remote_ip 192.0.2.0/24
    }
    respond @legacy_untrusted 403
    reverse_proxy 127.0.0.1:8080
}
```

## Operations

### Logs

```
docker compose logs -f overleaf             # startup scripts (my_init)
docker compose exec overleaf ls /var/log/overleaf
docker compose exec overleaf tail -f /var/log/overleaf/web.log
docker compose logs -f mongo redis
```

The Overleaf services write to files under `/var/log/overleaf` inside the
container (rotated by logrotate); container stdout is rotated by Docker
(`LOG_MAX_SIZE`, `LOG_MAX_FILE`).

### Backup and restore

Back up MongoDB and `overleaf-data` together (they reference each other).
Stopping `overleaf` first gives a consistent snapshot and flushes pending
document updates from Redis to MongoDB.

```
cd deploy && mkdir -p backup
docker compose stop overleaf
docker compose exec -T mongo mongodump --db sharelatex --archive --gzip > backup/mongo-$(date +%F).archive.gz
docker run --rm -v overleaf_overleaf-data:/data:ro -v "$PWD/backup:/backup" alpine \
  tar czf /backup/overleaf-data-$(date +%F).tgz -C /data .
docker compose start overleaf
```

Restore into a fresh deployment (same `.env`, same secrets):

```
docker compose up -d mongo redis
docker compose exec -T mongo mongorestore --drop --archive --gzip < backup/mongo-YYYY-MM-DD.archive.gz
docker run --rm -v overleaf_overleaf-data:/data -v "$PWD/backup:/backup" alpine \
  sh -c 'tar xzf /backup/overleaf-data-YYYY-MM-DD.tgz -C /data'
docker compose up -d
```

Replace `overleaf_` with your compose project name if you changed it. Redis
needs no backup if Overleaf was stopped cleanly. Keep `.env` (the secrets)
backed up separately and securely.

### Upgrading

1. Back up (above).
2. Update the source (`git pull`, or merge upstream into your branch).
3. `./build.sh --base build` (picks up OS, Node.js and TeX Live updates).
4. `docker compose up -d --wait`. Database migrations run at container start.

Read upstream's release notes for breaking changes, and MongoDB's upgrade
notes before changing `MONGO_IMAGE` across major versions (one major version at
a time, `featureCompatibilityVersion` steps).

### Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `docker compose` says `required variable ... is missing` | Fill in the REQUIRED block of `.env` |
| `pull access denied for overleaf-custom/overleaf-base` | The base image does not exist locally: run `./build.sh` |
| Build fails with `cannot allocate memory` / `Killed` | Not enough RAM for the build (see [Build](#build)) |
| `overleaf` restarts in a loop, log shows "Missing required secrets" | `OVERLEAF_INVITE_TOKEN_SECRET` not set |
| `overleaf` stays "starting" | First boot runs migrations; check `docker compose logs overleaf` and `/var/log/overleaf/web.log` |
| `mongo` never healthy | `docker compose exec mongo mongosh --eval 'rs.status()'`; on x86-64 check the CPU has AVX |
| Login loops back to the login page | `OVERLEAF_SECURE_COOKIE` set while the browser reaches the site over http, or the proxy does not send `X-Forwarded-Proto: https` |
| Real-time editing does not connect | Proxy does not forward WebSocket upgrades for `/socket.io` |
| Everyone logged out after re-creating the container | `OVERLEAF_SESSION_SECRET` changed |
| OIDC: button missing, 502, 400, 403 | See the troubleshooting table in the oidc-login README |

## Testing with Keycloak

`test/` contains a test-only setup that runs this compose file under the
project name `overleaf-deploy-test` with throwaway values (`test/test.env`)
and, optionally, a Keycloak with the module's test realm
(`test/docker-compose.keycloak.yml`, `test/keycloak.env`). The Keycloak
certificate (SAN `DNS:keycloak.test`) is generated at run time outside the
repository and trusted by Overleaf through `NODE_EXTRA_CA_CERTS`.

```
OVERLEAF_IMAGE=... deploy/test/keycloak-test.sh up-plain   # without OIDC
OVERLEAF_IMAGE=... deploy/test/keycloak-test.sh up         # with Keycloak + OIDC
node deploy/test/smoke-test.mjs plain|oidc                  # scripted checks
deploy/test/keycloak-test.sh destroy                        # remove containers + volumes
```

The issuer `https://keycloak.test:8443/realms/overleaf` is a network alias inside
Docker and a published port on the host. For a real browser add
`127.0.0.1 keycloak.test` to `/etc/hosts` and accept the self-signed
certificate; `smoke-test.mjs` maps the name itself. Before the OIDC checks,
create the local admin through the launchpad (`admin@example.com`, password as
in `smoke-test.mjs`). Test users: `alice` (in group), `bob` (not in group);
passwords in the module README.

## What was verified

Verified on Docker Desktop 29.5 (arm64, 4 GB VM), December 2026:

- `docker compose config` for the main file and with the Keycloak override;
  required-variable errors; unset variables are not passed to the container.
- The build-context filter: excluded paths are absent from the context
  (`.git`, `.yarn/cache`, `node_modules`, `public/js`, generated parsers,
  `deploy/`, notes), the context is about 75 MB.
- Base image build (`server-ce/Dockerfile-base`, native arm64): about 2 min, 1.1 GB.
- MongoDB/Redis: replica set initiated on first boot, healthy again after
  restart and after container re-creation, data kept; no published ports; the
  backend network has no outbound access.
- The compose mechanics of the `overleaf` service, using upstream's published
  `sharelatex/sharelatex:6.1.0` image as a stand-in (amd64 under emulation,
  **without** this fork's changes): healthy with `no-new-privileges` and
  `init: false`, `/status` and `/login` answer, admin creation through the
  launchpad, the `create-user.mjs` command above, login, and persistence across
  `down`/`up`.
- The backup/restore commands: `mongodump`/`mongorestore` round trip through
  `docker compose exec -T`, and the `tar` of a volume and its extraction into an
  emptied volume (with test data, not a full Overleaf instance).
- Keycloak override plumbing: Keycloak healthy, the issuer is identical from the
  host and from inside the Overleaf container, TLS trust works through
  `NODE_EXTRA_CA_CERTS` (and fails without it), the realm accepts the test
  redirect URI.

Not verified: the application image of this fork could not be built on the
4 GB test VM (out of memory during webpack), so the OIDC login of this fork
inside the container (alice/bob, `/login/legacy`, `POST /login` refusal, reset
redirect), `OIDC_ENABLE_LEGACY_LOGIN` inside the container, the image size and
the build time are untested. Run `deploy/test/keycloak-test.sh up` and
`node deploy/test/smoke-test.mjs oidc` on a build host with enough memory.
Also not verified: the reverse proxy snippets, S3 storage, SMTP and the TeX
Live extension example.
