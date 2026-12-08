# CI and lint configuration of this fork

The public Overleaf repository ships no CI, no ESLint configuration and no
Prettier configuration: upstream's real ones were stripped from the open-source
tree (`yarn lint` and `yarn format` call tools for which no config exists).
This directory holds the configuration the fork needs, kept under `.github/lint`
instead of the repository root so that it can never conflict with upstream files
when upstream is merged.

| File                 | Purpose                                                                 |
| -------------------- | ----------------------------------------------------------------------- |
| `prettierrc.json`    | Prettier options that reproduce upstream's style (see _Evidence_ below) |
| `format-paths.txt`   | The paths the format check covers                                       |
| `eslint.config.mjs`  | ESLint flat config, restricted to the fork-owned files                  |
| `check-lockfile.mjs` | Verifies the branch's `yarn.lock` changes against what Yarn resolves    |

The workflow is `.github/workflows/ci.yml`; the shared install steps are in
`.github/actions/setup-yarn`.

## Running the checks locally

Everything runs from the repository root through the repository's Yarn
(`corepack enable` once; Node 24, Yarn 4.18 from `packageManager`).

```sh
yarn install --mode=skip-build   # if the workspace is not installed yet

# format (Prettier, fork-owned paths)
grep -v -E '^\s*(#|$)' .github/lint/format-paths.txt \
  | xargs yarn prettier --config .github/lint/prettierrc.json --check
# ... and to fix what it finds: replace --check with --write

# lint (ESLint, fork-owned files only; extra paths are ignored by the config)
yarn eslint -c .github/lint/eslint.config.mjs --max-warnings 0 .

# unit tests (from services/web)
cd services/web
yarn vitest run modules/oidc-login test/unit/src/PasswordReset \
  test/unit/src/infrastructure/Features.test.mjs \
  $(find test/unit/src/User -name '*.test.mjs' \
      ! -name 'UserAuditLogHandler*' ! -name '*.sequential.test.mjs')

# lockfile (resolves only; rewrites yarn.lock in the work tree, so run it on a
# clean tree and `git checkout yarn.lock` afterwards)
yarn install --mode=update-lockfile
node .github/lint/check-lockfile.mjs "$(git merge-base HEAD upstream/main)"

# deployment files
cd deploy
docker compose --env-file test/test.env -f docker-compose.yml config --quiet
KEYCLOAK_CERT_DIR=/tmp/kc docker compose --env-file test/test.env \
  --env-file test/keycloak.env -f docker-compose.yml \
  -f test/docker-compose.keycloak.yml config --quiet
```

Acceptance tests of the OIDC module need MongoDB as a single-node replica set
and Redis:

```sh
docker run -d --name fork-mongo -p 127.0.0.1:27017:27017 mongo:8.0 --replSet overleaf
docker exec fork-mongo mongosh --quiet --eval \
  'rs.initiate({_id: "overleaf", members: [{_id: 0, host: "127.0.0.1:27017"}]})'
docker run -d --name fork-redis -p 127.0.0.1:6379:6379 redis:6.2

cd services/web
MONGO_CONNECTION_STRING='mongodb://127.0.0.1:27017/test-overleaf?directConnection=true' \
REDIS_HOST=127.0.0.1 OVERLEAF_APP=server-ce NODE_ENV=test \
OVERLEAF_CONFIG=$PWD/modules/oidc-login/test/acceptance/config/settings.test.js \
BASE_CONFIG=$PWD/test/acceptance/config/settings.test.server-ce.js \
  yarn mocha --recursive --timeout 25000 --exit \
    --require test/acceptance/bootstrap.js modules/oidc-login/test/acceptance
```

## What CI covers

| Job               | Checks                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| `lockfile`        | Every `yarn.lock` entry this branch added or changed is what `yarn install` resolves. Gate for the Yarn-based jobs. |
| `format`          | Prettier on `format-paths.txt` (OIDC module, `deploy/`, `.github/`, root README, patched core files).               |
| `lint`            | ESLint on the OIDC module, `deploy/` and the core files the fork patched where upstream code does not interfere.    |
| `unit`            | Vitest: `modules/oidc-login`, `PasswordReset`, `Features`, and the `User` suites (minus one pre-existing failure).  |
| `acceptance-oidc` | The module's acceptance suite against the in-process fake identity provider (MongoDB replica set + Redis).          |
| `deploy-config`   | `docker compose config` for `deploy/docker-compose.yml`, alone and with the Keycloak override.                      |

## What CI deliberately does not cover

- **Upstream code.** Upstream's own lint rules and tests are not run. The whole
  `services/web` unit tree is not run either: it has failures that exist
  without this fork (see below) and its `*.sequential` suites need MongoDB.
- **Pug templates.** The Prettier Pug plugin cannot reproduce upstream's
  formatting (it always writes `main#id.class` where upstream has
  `main.class#id`, and there is no option to change that: 87 of 92 untouched
  upstream templates would be reformatted), so `.pug` files are not checked.
- **`@overleaf/no-raw-req-access`.** It enforces upstream's `parseReq()` (zod)
  convention. The OIDC callback has to forward the whole query string to
  `openid-client` and validates the fields it reads itself, so enabling the rule
  would mean rewriting the callback; it is left off in `eslint.config.mjs`.
  `no-throw-in-callback` is enabled; `no-mocha-before` is Cypress-only.
- **Large upstream files patched in a few lines** (`router.mjs`,
  `UserPagesController.mjs` and its test, `password-section.tsx`) are not linted:
  linting them without upstream's config reports findings that are not ours
  (unused Express `next` arguments, disable comments for React plugins that are
  not installed). They are still format-checked and covered by their unit tests.
- **The Keycloak end-to-end test** (`test/keycloak`, needs Docker and a Keycloak
  image) and **building the Docker image** (4 GB of memory and many minutes of
  webpack). Both are better run by hand; see `deploy/README.md`.

## Why `yarn install --immutable` is not used

GitHub Actions sets `CI=true`, and Yarn then defaults to immutable installs. The
workflow therefore sets `YARN_ENABLE_IMMUTABLE_INSTALLS=false` (job-level env and
in `.github/actions/setup-yarn`). Locally, run the commands above with
`CI=true YARN_ENABLE_IMMUTABLE_INSTALLS=false` to reproduce CI exactly.

The `yarn.lock` of the public repository is a snapshot of upstream's private
monorepo. On a pristine checkout of upstream `main`, `yarn install --immutable`
fails with `YN0028: The lockfile would have been modified by this install`
(Yarn wants to prune about 330 unused entries and re-resolve others), so the check
can never pass here regardless of this fork. `check-lockfile.mjs` replaces it:
it parses the lockfile at the merge base, at `HEAD` and after
`yarn install --mode=update-lockfile`, and fails when an entry this branch
added or changed differs from what Yarn resolves, or when a removed entry is
still resolved. Unrelated drift is only reported.

## Evidence that `prettierrc.json` matches upstream

The options are the style the code base visibly uses: no semicolons, single
quotes, ES5 trailing commas, `arrowParens: avoid`, and double quotes in YAML.
Measured with the repository's patched Prettier 3.7.4 and this config over
files that this fork did not touch (`git ls-files` at the merge base, minus the
files changed by the fork):

- 2,996 JS, MJS, TS, TSX and JSON files (`services/web` app, modules, frontend,
  tests, config, scripts, all libraries, tools): 2,995 unchanged. The only
  difference is the generated Lottie animation
  `frontend/js/shared/lottie/ciam-welcome-animation.json`.
- All YAML files outside `deploy/`: unchanged.
- 40 Markdown files: 38 unchanged (`server-ce/hotfix/5.5.3/NOTES.md` and a
  vendored `LICENSE.md` differ).
- `services/web/locales/{de,fr,es}.json` and `extracted-translations.json`:
  unchanged.

## Known failures unrelated to this fork

These fail the same way on upstream `main` without the fork's changes and are
the reason the unit job lists suites instead of running the whole tree:

- `test/unit/src/Authentication`: 11 `requireOauth` tests, because
  `modules/oauth2-server` is not part of Community Edition.
- `test/unit/src/User/UserAuditLogHandler.test.mjs`:
  "includes managedSubscriptionId for managed group user events".
- `test/unit/src/Settings/Settings.test.mjs`: 9 failures (verified at the merge base: 9 of its 10 tests fail there too).
- `*.sequential.test.mjs` suites need MongoDB.
- `yarn install --immutable` (see above).
