import * as client from 'openid-client'
import Settings from '@overleaf/settings'
import { OidcCallbackError } from './OidcErrors.mjs'

/** @type {Map<string, client.Configuration>} */
const discoveryCache = new Map()

/**
 * Discover the provider metadata once per issuer. A failed discovery is not
 * cached, so that the next login attempt retries.
 *
 * @param {{ issuer: string, clientId: string, clientSecret: string }} config
 * @returns {Promise<client.Configuration>}
 */
async function getConfiguration(config) {
  const cached = discoveryCache.get(config.issuer)
  if (cached) {
    return cached
  }
  const configuration = await client.discovery(
    new URL(config.issuer),
    config.clientId,
    undefined,
    client.ClientSecretBasic(config.clientSecret)
  )
  // openid-client only verifies the ID-token signature (against the provider
  // JWKS) once non-repudiation checks are enabled on the configuration
  client.enableNonRepudiationChecks(configuration)
  discoveryCache.set(config.issuer, configuration)
  return configuration
}

function getRedirectUri() {
  return `${Settings.siteUrl.replace(/\/+$/, '')}/auth/oidc/callback`
}

/**
 * Build the identity provider authorization URL (authorization-code flow with
 * PKCE S256, state and nonce) and remember the checks in `req.session.oidc`.
 *
 * @param {{ session: Record<string, any> }} req
 * @param {{ issuer: string, clientId: string, clientSecret: string, scopes: string }} config
 * @returns {Promise<string>}
 */
async function buildAuthorizationUrl(req, config) {
  const configuration = await getConfiguration(config)
  const state = client.randomState()
  const nonce = client.randomNonce()
  const codeVerifier = client.randomPKCECodeVerifier()
  const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier)

  req.session.oidc = { state, nonce, codeVerifier }

  const url = client.buildAuthorizationUrl(configuration, {
    redirect_uri: getRedirectUri(),
    scope: config.scopes,
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  })
  return url.href
}

/**
 * Validate the callback (state, PKCE, and via openid-client the ID token:
 * signature against the provider JWKS, issuer, audience, expiry, nonce) and
 * return the ID-token claims merged with the userinfo claims.
 *
 * @param {{ session: Record<string, any>, query: Record<string, unknown> }} req
 * @param {{ issuer: string, clientId: string, clientSecret: string }} config
 * @returns {Promise<Record<string, unknown>>}
 */
async function completeCallback(req, config) {
  const stored = req.session.oidc
  // Single use: drop the checks before anything else can fail or hit the network
  delete req.session.oidc

  if (!stored) {
    throw new OidcCallbackError('missing oidc session state')
  }
  if (typeof req.query.error === 'string') {
    throw new OidcCallbackError('identity provider returned an error', {
      error: req.query.error,
      errorDescription: req.query.error_description,
    })
  }
  if (req.query.state !== stored.state) {
    throw new OidcCallbackError('state mismatch')
  }

  const currentUrl = new URL(getRedirectUri())
  for (const [key, value] of Object.entries(req.query)) {
    if (typeof value === 'string') {
      currentUrl.searchParams.append(key, value)
    }
  }

  let tokens
  try {
    const configuration = await getConfiguration(config)
    tokens = await client.authorizationCodeGrant(configuration, currentUrl, {
      pkceCodeVerifier: stored.codeVerifier,
      expectedNonce: stored.nonce,
      expectedState: stored.state,
    })
  } catch (err) {
    throw new OidcCallbackError('authorization code exchange failed').withCause(
      err
    )
  }

  const idTokenClaims = tokens.claims()
  if (!idTokenClaims) {
    throw new OidcCallbackError('token response has no ID token')
  }

  let userInfo = {}
  try {
    const configuration = await getConfiguration(config)
    const fetched = await client.fetchUserInfo(
      configuration,
      tokens.access_token,
      idTokenClaims.sub
    )
    // The library already rejects a different subject; keep the check explicit
    if (fetched.sub === idTokenClaims.sub) {
      userInfo = fetched
    }
  } catch {
    // userinfo is optional: fall back to the ID-token claims
  }

  return { ...userInfo, ...idTokenClaims }
}

export { buildAuthorizationUrl, completeCallback }
