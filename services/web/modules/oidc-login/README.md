# oidc-login

Generic OpenID Connect (OIDC) login for Overleaf Community Edition. Users sign in
with an account from any standards-compliant identity provider (Authentik,
Keycloak, ...), access is limited to members of one group, and passwords live
only in the identity provider. Nothing in the code names a provider: switching
providers is a configuration change.

The module is enabled by default in `moduleImportSequence`, but it does nothing
(no routes, no guards) until `OIDC_ISSUER` and `OIDC_CLIENT_ID` are set.

## How it works

### Login flow

1. The login page shows a "Sign in with `<OIDC_PROVIDER_NAME>`" button that links
   to `GET /auth/oidc`. A user who already has a session is sent to `/project`.
2. `/auth/oidc` discovers the provider (`<issuer>/.well-known/openid-configuration`),
   stores `state`, `nonce` and a PKCE verifier in the session, and redirects to
   the provider (authorization code flow, PKCE S256, client authentication with
   `client_secret_basic`).
3. The provider redirects back to `GET /auth/oidc/callback`. The module checks the
   `state`, exchanges the code, and lets `openid-client` validate the ID token
   (the signature against the provider's JWKS, issuer, audience, expiry and
   nonce) and the provider checks the PKCE verifier. The `state`, `nonce` and
   verifier in the session are single use. The userinfo endpoint is then queried and its claims are merged
   under the ID-token claims (ID token wins); a userinfo failure is ignored.
4. If `OIDC_REQUIRED_GROUP` is set, the groups claim must contain it (see below),
   otherwise the user gets a 403 page and nothing is created or linked.
5. The Overleaf user is resolved (next section) and handed to the normal
   `finishLogin`, so suspended accounts, the audit log (method `OIDC login`) and
   the post-login redirect behave as for any login. Linking or creating an
   account also writes a `link-sso` audit entry.

Error pages: 403 for a missing group, an unverified email, an identity conflict or
a missing email claim; 400 for a failed callback (state mismatch, provider error,
code exchange or token validation failure); 502 when discovery fails.

### Group check

The claim named by `OIDC_GROUPS_CLAIM` may be an array or a single string. A group
matches when it equals `OIDC_REQUIRED_GROUP` exactly (case sensitive) after one
leading `/` is removed from both sides, so `/overleaf` (Keycloak group path) and
`overleaf` are the same group. There is no substring matching. A required group
that normalizes to an empty string (for example `/`) matches nobody. If
`OIDC_REQUIRED_GROUP` is not set there is no group check and a warning is logged
at startup.

The group is checked on every login, including for already-linked users.

### User resolution

The identity key is the provider's `sub` claim, stored in the user's
`thirdPartyIdentifiers` under `OIDC_PROVIDER_ID`. In order:

1. `sub` is already linked: log that user in. No email checks, no email sync.
2. No `email` claim: refused (403).
3. The email matches no local account (primary or secondary address): a new user
   is created with first name from `given_name` (else `name`), last name from
   `family_name`, no local password, and `confirmedAt` set only when the email is
   verified.
4. The email matches a local account that is already linked to a different `sub`
   under this provider: refused (403), never re-linked.
5. Otherwise the account is linked and keeps its projects, but only when both:
   - the provider vouches for the email (`email_verified: true`, or
     `OIDC_ASSUME_EMAIL_VERIFIED=true`), and
   - the local account holds the address as trusted: the address has `confirmedAt`,
     or it is the account's primary address and public registration is closed.

   Anything else is refused with a 403 page ("ask an administrator to link your
   account"). Unique-index conflicts while creating or linking are mapped to a 403
   as well, not a 500.

Why the registration-closed rule: the provider verifying the address is not enough,
because an attacker could add a victim's address to their own local account, or
pre-register it, and then receive the victim's login. A secondary address therefore
always needs `confirmedAt` locally. Accounts created by an admin in Community
Edition (launchpad, `create-user` script) never get `confirmedAt`, and with
registration closed the primary address of an account can only have come from an
admin, so a primary address is trusted without it. The rule keys on
`Features.hasFeature('registration')` being off, as it is in CE; on a build where
that feature is on, the primary address needs `confirmedAt` too.

### Password routes while OIDC is on

| Route                                                  | Behaviour                                                                    |
| ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `GET /login`                                           | Shows only the provider button                                               |
| `POST /login`                                          | Always 403, before any password check                                        |
| `GET/POST /login/legacy`                               | Password form for local admins only (see below)                              |
| `GET /user/password/reset`, `GET /user/password/set`   | 302 to `OIDC_PASSWORD_URL` (http/https only), or to `/login` when unset      |
| `POST /user/password/reset`, `POST /user/password/set` | 403 JSON                                                                     |
| Settings page                                          | The password section shows a link to `OIDC_PASSWORD_URL` (hidden when unset) |

In addition, the `preFinishLogin` hook refuses any password-based login of a
non-admin whatever the route (audit methods `Password login` and
`Password reset, set new password`), so a local password can never produce a
session for a non-admin.

`/login/legacy` is an emergency door for local admins. It only exists when
`enableLegacyLogin` is on (`OIDC_ENABLE_LEGACY_LOGIN=true`). A user passes if `user.isAdmin === true` (the document
flag, not `hasAdminAccess`, which is false for everybody in CE unless
`ADMIN_PRIVILEGE_AVAILABLE=true`). The usual rate limits and captcha still apply.

## Configuration

Set these as environment variables of the `web` process (in the CE container, the
`sharelatex` service; in [`deploy/docker-compose.yml`](../../../../deploy/README.md), the
`overleaf` service, with every variable documented in `deploy/.env.example`). The feature is on when `OIDC_ISSUER` and `OIDC_CLIENT_ID`
are both set.

| Variable                     | Meaning                                                                                                                   | Default                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `OIDC_ISSUER`                | Issuer URL (must be `https`); discovery at `<issuer>/.well-known/openid-configuration`                                    | none (required)                                 |
| `OIDC_CLIENT_ID`             | Client ID                                                                                                                 | none (required)                                 |
| `OIDC_CLIENT_SECRET`         | Client secret (confidential client). Keep it out of git                                                                   | none (required)                                 |
| `OIDC_PROVIDER_ID`           | Value stored in `thirdPartyIdentifiers.providerId`                                                                        | `oidc`                                          |
| `OIDC_PROVIDER_NAME`         | Label of the login button                                                                                                 | `SSO`                                           |
| `OIDC_SCOPES`                | Requested scopes, space separated                                                                                         | `openid profile email`                          |
| `OIDC_GROUPS_CLAIM`          | Claim holding the user's groups                                                                                           | `groups`                                        |
| `OIDC_REQUIRED_GROUP`        | Group required to sign in (leading `/` ignored)                                                                           | unset: no group check, startup warning          |
| `OIDC_PASSWORD_URL`          | Where "change password" and the reset page point                                                                          | unset: link hidden, reset redirects to `/login` |
| `OIDC_ASSUME_EMAIL_VERIFIED` | Treat a missing or false `email_verified` as true                                                                         | `false`                                         |
| `OIDC_ENABLE_LEGACY_LOGIN`   | `true` turns on `enableLegacyLogin`: the `/login/legacy` password form for local admins (see below). Any other value: off | `false`                                         |

The redirect URI is `<SITE_URL>/auth/oidc/callback`, where the site URL is
`OVERLEAF_SITE_URL` in the CE image (`siteUrl` setting). It must match what is
registered at the provider exactly.

## Requirements

- **`OIDC_ENABLE_LEGACY_LOGIN=true`** (setting `enableLegacyLogin`) to keep the
  `/login/legacy` emergency login. Without it, local admins have no web login at
  all while OIDC is on. A settings file loaded through `OVERLEAF_CONFIG` that sets
  `enableLegacyLogin` explicitly still wins over the environment variable.
- **`https` issuer.** `openid-client` refuses to talk to a plain `http` issuer
  (`OAUTH_HTTP_REQUEST_FORBIDDEN`). An internal provider URL such as
  `http://authentik:9000/...` therefore does not work; use its https URL (the
  provider's certificate must be trusted by the Overleaf container, for example via
  `NODE_EXTRA_CA_CERTS` for a private CA).
- **Dependency pins** in the root `package.json`: the scoped resolution
  `"openid-client/jose": "6.2.18"` must stay **before** the global `"jose": "4.15.5"`
  pin. Yarn applies the first matching resolution, so the order lets `openid-client`
  v6 use jose 6 while the rest of the monorepo stays on jose 4. If the order is
  swapped, `openid-client` gets jose 4 and fails at runtime.
- **Create the first local admin before exposing an OIDC-only instance.** Launchpad's
  `POST /launchpad/register_admin` stays open while no admin exists, so anyone who can
  reach it first could create one. That admin (with `OIDC_ENABLE_LEGACY_LOGIN=true`) logs in at
  `/login/legacy` and bypasses the group check entirely.
- The module's `index.mjs` reads the settings at startup to register routes, so
  changing OIDC settings needs a restart.

## Security notes and operational caveats

1. **Audit existing accounts before enabling OIDC.** With registration closed, an
   unconfirmed _primary_ address is trusted for linking. Before OIDC is on, a local
   user could have changed their primary address to a colleague's not-yet-registered
   address; that colleague's first OIDC login would then link to (and enter) the
   other user's account. List accounts whose primary email has no `confirmedAt` or
   may have been edited by users, and fix or remove them first.
2. **Activation and password reset are blocked.** The user-activate form
   (`POST /user/password/set`) and all password-reset routes are refused. Invited
   users must sign in through OIDC. Admins cannot reset a forgotten local password
   from the web UI while OIDC is on; use the server scripts.
3. **`/login/legacy` is for local admins only and should be restricted by IP.** The
   non-admin refusal happens after the password has been verified, so the endpoint is
   a rate-limited password oracle for non-admin accounts (no session is created).
   Restrict `/login/legacy` to trusted addresses at the reverse proxy.
4. **OIDC-created users have no local password.** They cannot use `/login/legacy`.
5. `POST /user/password/update` stays reachable for authenticated local users (it
   needs the current password, so it is not a bypass), and `POST /user/reconfirm`
   still sends reset links, which now land on blocked routes.
6. **The discovery cache is per process and keyed by issuer.** A failed discovery is
   not cached. Restart the web process after changing the issuer's configuration.
7. **`OIDC_REQUIRED_GROUP` unset means no group check** (any user of the provider can
   sign in; a warning is logged at startup). A value that normalizes to empty (for
   example `/`) fails closed. Also enforce the group in the provider (application
   policy), so the check exists in both places.
8. **No RP-initiated logout.** Logging out of Overleaf ends only the Overleaf session;
   the provider session stays, so the next click on the button signs the user back in
   without a password prompt.
9. Users are not deprovisioned: removing someone from the group stops new logins, but an
   open Overleaf session lives until it expires, and an already-created Overleaf user
   is not deleted or suspended.
10. `OIDC_ASSUME_EMAIL_VERIFIED=true` makes the module trust the email in the token
    even if the provider says it is unverified. Only use it when users cannot edit
    their own email at the provider (see the attack described in the Authentik section).

## Provider setup

Create a confidential client with the authorization code flow, redirect URI
`<SITE_URL>/auth/oidc/callback`, and make the provider put the user's groups in the
ID token (or userinfo) under the claim named by `OIDC_GROUPS_CLAIM`.

### Authentik

1. **Provider**: Applications > Providers > Create > _OAuth2/OpenID Provider_.
   Client type _Confidential_. Note the client ID and secret. Add the redirect URI
   `<SITE_URL>/auth/oidc/callback` (strict match). Signing key: any RS256 key.
2. **Scopes**: in the provider's _Advanced protocol settings > Scopes_ select the
   default `email` and `profile` mappings plus a mapping that emits the groups claim.
   Some Authentik versions already emit `groups` in the default `profile` mapping; if
   yours does not, create a _Scope mapping_ with scope name `groups` and expression
   `return {"groups": [group.name for group in request.user.ak_groups.all()]}`
   and select it. Check the claims with the provider's token preview. Set
   `OIDC_SCOPES="openid profile email groups"`.
3. **Application**: Applications > Create, name `Overleaf`, slug e.g. `overleaf`,
   provider = the one above.
4. **Group policy**: create the group `overleaf` (Directory > Groups), add the allowed
   users, then on the application's _Policy / Group / User bindings_ tab bind a
   _group_ binding for `overleaf`. Authentik then denies everyone else before
   Overleaf sees them, and Overleaf checks the claim again.
5. **`email_verified`**: if your provider reports `email_verified: false` or omits
   it, either create a custom `email` scope mapping returning
   `{"email": request.user.email, "email_verified": True}` and use it instead of
   the default, or set `OIDC_ASSUME_EMAIL_VERIFIED=true`.

   > **Both options are only safe if users cannot edit their own email at the
   > provider.** Attack: a group member changes their provider email to the address
   > of an existing Overleaf admin; the token then says that address is verified,
   > and because unconfirmed primary emails are trusted for linking while
   > registration is closed, the member is linked into the admin's account. The
   > same applies to any pre-existing account with an unconfirmed primary email
   > (see caveat 1). Disable "Allow users to change email" in Authentik (the exact
   > location depends on your Authentik version; check Admin > System > Settings),
   > and check or link existing accounts, admins first, deliberately (for example
   > log in as each admin once yourself) before opening the instance to the group.

6. **Overleaf**:

   ```
   OIDC_ISSUER=https://authentik.example.com/application/o/overleaf/
   OIDC_CLIENT_ID=<client id>
   OIDC_CLIENT_SECRET=<client secret>
   OIDC_PROVIDER_ID=authentik
   OIDC_PROVIDER_NAME=Authentik
   OIDC_SCOPES=openid profile email groups
   OIDC_REQUIRED_GROUP=overleaf
   OIDC_PASSWORD_URL=https://authentik.example.com/if/user/#/settings
   ```

### Keycloak

1. **Client**: Clients > Create client, type _OpenID Connect_, Client ID `overleaf`.
   Client authentication _On_ (confidential), Authentication flow: _Standard flow_
   only. Valid redirect URI `<SITE_URL>/auth/oidc/callback`. Under _Advanced_, set
   _Proof Key for Code Exchange Code Challenge Method_ to `S256`. Copy the secret
   from the _Credentials_ tab.
2. **Groups**: create a group `overleaf` and add users. Under the client's
   _Client scopes > overleaf-dedicated > Add mapper > By configuration > Group
   Membership_: Name `groups`, Token Claim Name `groups`, _Full group path_ **off**
   (values like `overleaf`) or on (values like `/overleaf`, which the module also
   matches), _Add to ID token_ On, _Add to userinfo_ On.
3. `email_verified` is emitted natively; leave `OIDC_ASSUME_EMAIL_VERIFIED` unset.
4. **Overleaf**:

   ```
   OIDC_ISSUER=https://keycloak.example.com/realms/<realm>
   OIDC_CLIENT_ID=overleaf
   OIDC_CLIENT_SECRET=<client secret>
   OIDC_PROVIDER_ID=keycloak
   OIDC_PROVIDER_NAME=Keycloak
   OIDC_REQUIRED_GROUP=overleaf
   OIDC_PASSWORD_URL=https://keycloak.example.com/realms/<realm>/account
   ```

   The default scopes are enough because the group mapper is attached to the client.
   Verified against Keycloak 26.0 (`start-dev`): the discovery `issuer` equals the
   configured URL only if Keycloak knows its public URL (`KC_HOSTNAME=https://<host>`;
   behind a proxy also `KC_PROXY_HEADERS`), otherwise it is derived from the request
   and the issuer check fails. The mapper with Full group path off yields
   `"groups": ["overleaf"]`; `OIDC_REQUIRED_GROUP` may be written `overleaf` or
   `/overleaf`. A member whose email is not verified in Keycloak
   (`email_verified: false`) gets a new account created with an unconfirmed email, but
   is refused (403) when a local account already holds that address.

### Switching providers

Another provider issues different `sub` values, so existing users are re-linked by
email: set the new `OIDC_PROVIDER_ID` (a new id means the old links are ignored) and
the users' first login under it goes through rule 5 above (verified email, trusted local
address). Their projects are kept. Old `thirdPartyIdentifiers` entries under the
previous provider id stay on the documents and are harmless. If you keep the same
`OIDC_PROVIDER_ID` but the `sub` values change, the login is refused as an identity
conflict (rule 4); use a new id instead.

## Troubleshooting

| Symptom                                                           | Likely cause                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Login page shows the password form, no button                     | `OIDC_ISSUER` or `OIDC_CLIENT_ID` is not set in the web process, or the process was not restarted                                                                                                                                                                                                                                |
| 502 error page right after clicking the button                    | Discovery failed: wrong issuer URL, issuer not `https` (`OAUTH_HTTP_REQUEST_FORBIDDEN`), provider unreachable or its certificate not trusted. See the web logs (`failed to start OIDC login`)                                                                                                                                    |
| 400 after returning from the provider                             | State mismatch or lost session (cookie blocked, `SameSite`/proxy issue, second tab), provider returned an error, or token validation failed: redirect URI mismatch, wrong client secret, clock skew, issuer in the token differs from `OIDC_ISSUER` (trailing slash!), missing nonce. Logs: `OIDC login rejected` with the cause |
| 403 "group required" for a valid user                             | The groups claim is missing in the token (scope mapping/mapper not attached, `groups` missing from `OIDC_SCOPES`), `OIDC_GROUPS_CLAIM` differs from the real claim name, or group name differs in case or spelling. Log line `OIDC login rejected: group missing`                                                                |
| 403 "email not verified"                                          | Provider sent `email_verified: false` or no claim; or the local account holds the address unconfirmed as a secondary address (or, on open-registration builds, as primary). Fix the provider mapping, `OIDC_ASSUME_EMAIL_VERIFIED`, or confirm the address locally                                                               |
| 403 "account conflict"                                            | The email or the `sub` is already linked to a different identity under this provider id. An admin must resolve it (remove the stale link or use a new `OIDC_PROVIDER_ID`)                                                                                                                                                        |
| 403 with no email                                                 | The token has no `email` claim: add the `email` scope                                                                                                                                                                                                                                                                            |
| `POST /login` returns 403                                         | Intended while OIDC is on. Use the button, or `/login/legacy` as a local admin                                                                                                                                                                                                                                                   |
| `/login/legacy` redirects to `/login` instead of showing the form | The route does not exist: `OIDC_ENABLE_LEGACY_LOGIN` is not `true` (or a settings file sets `enableLegacyLogin: false`)                                                                                                                                                                                                          |
| Admin cannot use `/login/legacy`                                  | The account's `isAdmin` flag is not true, or the account has no local password (OIDC-created)                                                                                                                                                                                                                                    |
| Lost password, OIDC on                                            | Reset at the provider; for a local admin use the server scripts, the web reset is blocked                                                                                                                                                                                                                                        |

## Manual verification checklist

Against the real Authentik (and repeat the first two against a Keycloak realm to
show provider neutrality):

- [ ] A member of the `overleaf` group clicks the button, signs in and lands on `/project`.
- [ ] A user outside the group is refused with the 403 page; no session, no user created.
- [ ] A new user is created with the right name and email, with no password.
- [ ] A local user whose email matches (verified at the provider) is linked and keeps their projects.
- [ ] `POST /login` with a valid local password is refused (403).
- [ ] A local admin can sign in at `/login/legacy`.
- [ ] A local non-admin is refused at `/login/legacy` and gets no session.
- [ ] The settings page shows the link to the provider's password page instead of the password form.
- [ ] `/user/password/reset` redirects to `OIDC_PASSWORD_URL`.
- [ ] Keycloak: repeat member signs in / non-member refused.

## Testing against Keycloak locally

`test/keycloak` holds a realm import (`realm-overleaf.json`: client `overleaf`,
group `overleaf` with a Group Membership mapper, users alice (member), bob (not a
member), carol (member, email not verified); test-only credentials), a script that
starts Keycloak over https, and a mocha driver that walks the real login form. It
needs Docker plus the MongoDB/Redis of the acceptance environment, and is skipped
unless `KEYCLOAK_ISSUER` is set (it is not part of the default acceptance run).

```
cd services/web
modules/oidc-login/test/keycloak/run-keycloak.sh   # https://127.0.0.1:8443, container oidc-test-keycloak
export MONGO_CONNECTION_STRING='mongodb://127.0.0.1:27017/test-overleaf?directConnection=true' \
  REDIS_HOST=127.0.0.1 OVERLEAF_APP=server-ce NODE_ENV=test \
  KEYCLOAK_ISSUER=https://127.0.0.1:8443/realms/overleaf \
  OVERLEAF_CONFIG=$PWD/modules/oidc-login/test/keycloak/settings.test.js \
  BASE_CONFIG=$PWD/test/acceptance/config/settings.test.server-ce.js
yarn mocha --recursive --timeout 25000 --exit --require test/acceptance/bootstrap.js \
  modules/oidc-login/test/keycloak
docker rm -f oidc-test-keycloak                    # when done
```

## Run it locally and try it in a browser

A throwaway instance with the test Keycloak (everything below is test-only). Needs
Docker, the `oidc-test-mongo` (replica set) and `oidc-test-redis` containers from the
acceptance setup, and the repository's Yarn/PnP install.

```
cd services/web/modules/oidc-login/test/keycloak
./dev-build.sh      # once, ~2 min: builds public/ (git-ignored); restores babel.config.cjs afterwards
./dev-up.sh         # Keycloak (https://127.0.0.1:8443) + web app on http://127.0.0.1:3000, prints the PID
# once, local admin for /login/legacy (run from services/web with the env of dev-up.sh):
cd ../../../..
MONGO_CONNECTION_STRING='mongodb://127.0.0.1:27017/sharelatex?directConnection=true' REDIS_HOST=127.0.0.1 \
  OVERLEAF_APP=server-ce WEB_API_USER=overleaf WEB_API_PASSWORD=x \
  OVERLEAF_CONFIG=$PWD/modules/oidc-login/test/keycloak/dev-settings.js \
  yarn node modules/oidc-login/test/keycloak/dev-create-admin.mjs
```

Open http://127.0.0.1:3000/login and click "Sign in with Keycloak". The browser warns
about Keycloak's self-signed certificate (`https://127.0.0.1:8443`): accept it once.

| User                | Password                  | Expected                                                              |
| ------------------- | ------------------------- | --------------------------------------------------------------------- |
| `alice`             | `test-only-alice-pw`      | in group `overleaf`: signs in, account created                        |
| `bob`               | `test-only-bob-pw`        | not in the group: 403 page                                            |
| `carol`             | `test-only-carol-pw`      | in group, email not verified: account created unconfirmed             |
| `admin@example.com` | `test-only-admin-pw-1234` | local admin: password form at http://127.0.0.1:3000/login/legacy only |

Keycloak admin console: https://127.0.0.1:8443 (`admin` / `admin`). The web log is
`/tmp/oidc-dev-web.log` (override with `DEV_LOG`); the app uses the database `sharelatex`.

Stop and clean up:

```
modules/oidc-login/test/keycloak/dev-down.sh        # stops the web app
docker rm -f oidc-test-keycloak                      # removes Keycloak
docker exec oidc-test-mongo mongosh --quiet --eval 'db.getSiblingDB("sharelatex").dropDatabase()'
```

## Tests

- Unit: `yarn vitest run modules/oidc-login` (from `services/web`).
- Acceptance (fake provider): `modules/oidc-login/test/acceptance`, run with the module acceptance
  runner (`yarn test:acceptance:run_dir -- modules/oidc-login/test/acceptance/src`
  in the project's acceptance environment, which needs MongoDB and Redis). It starts a
  fake OIDC provider on port 23999 (https, self-signed; the test relaxes TLS
  verification for its own process) and uses
  `test/acceptance/config/settings.test.js` to enable OIDC for this module's run only.

### CI

The fork's GitHub Actions workflow (`.github/workflows/ci.yml`) runs the format,
lint, unit and acceptance checks for this module, the lockfile check and the
`deploy/` compose validation. The configuration lives in `.github/lint/`; its
README lists the exact commands to run each check locally and what is
deliberately not covered.
