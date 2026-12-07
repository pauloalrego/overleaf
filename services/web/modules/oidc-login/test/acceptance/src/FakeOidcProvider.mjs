import crypto from 'node:crypto'
import https from 'node:https'
import { FAKE_OIDC_TLS } from './FakeOidcTls.mjs'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'

const KEY_ID = 'test-key-1'

/**
 * Minimal OpenID Connect provider for acceptance tests: discovery, JWKS,
 * token and userinfo endpoints. The authorization endpoint is advertised but
 * never served, tests read the redirect URL produced by Overleaf and ask the
 * provider for a code with `issueCode`.
 */
export default class FakeOidcProvider {
  /**
   * @param {object} options
   * @param {number} options.port
   * @param {string} options.clientId
   * @param {string} options.clientSecret
   */
  constructor({ port, clientId, clientSecret }) {
    this.port = port
    this.clientId = clientId
    this.clientSecret = clientSecret
    this.issuer = `https://127.0.0.1:${port}`
    /** @type {Map<string, { nonce: string, codeChallenge: string, claims: object }>} */
    this.codes = new Map()
    this.server = null
    this.keys = null
    this.publicJwk = null
  }

  async start() {
    this.keys = await generateKeyPair('RS256')
    this.publicJwk = {
      ...(await exportJWK(this.keys.publicKey)),
      kid: KEY_ID,
      alg: 'RS256',
      use: 'sig',
    }
    this.server = https.createServer(FAKE_OIDC_TLS, (req, res) => {
      this.handle(req, res).catch(err => {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'server_error', detail: err.message }))
      })
    })
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(this.port, '127.0.0.1', resolve)
    })
  }

  async stop() {
    if (!this.server) {
      return
    }
    this.server.closeAllConnections()
    await new Promise(resolve => this.server.close(resolve))
    this.server = null
  }

  /**
   * Authorization code for the claims of one fake end user, bound to the
   * nonce and PKCE challenge Overleaf sent in its authorization request.
   *
   * @param {URL} authorizationUrl the URL Overleaf redirected the browser to
   * @param {object} claims ID-token claims (sub, email, groups, ...)
   * @param {{ forgeSignature?: boolean }} [options] sign the ID token with a
   *   key that is not in the JWKS
   * @returns {string} the code to hand to the callback
   */
  issueCode(authorizationUrl, claims, { forgeSignature = false } = {}) {
    const params = authorizationUrl.searchParams
    const code = crypto.randomBytes(16).toString('hex')
    this.codes.set(code, {
      nonce: params.get('nonce'),
      codeChallenge: params.get('code_challenge'),
      claims,
      forgeSignature,
    })
    return code
  }

  async handle(req, res) {
    const url = new URL(req.url, this.issuer)
    if (
      req.method === 'GET' &&
      url.pathname === '/.well-known/openid-configuration'
    ) {
      return this.json(res, 200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        userinfo_endpoint: `${this.issuer}/userinfo`,
        jwks_uri: `${this.issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic'],
        code_challenge_methods_supported: ['S256'],
      })
    }
    if (req.method === 'GET' && url.pathname === '/jwks') {
      return this.json(res, 200, { keys: [this.publicJwk] })
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      return this.token(req, res)
    }
    if (req.method === 'GET' && url.pathname === '/userinfo') {
      return this.userinfo(req, res)
    }
    return this.json(res, 404, { error: 'not_found' })
  }

  async token(req, res) {
    // RFC 6749 2.3.1: both parts are form-urlencoded before base64 (the
    // library also escapes '-' as %2D), so decode them like a real provider
    const [scheme, encoded = ''] = (req.headers.authorization || '').split(' ')
    const [id = '', secret = ''] = Buffer.from(encoded, 'base64')
      .toString()
      .split(':')
      .map(part => decodeURIComponent(part))
    if (
      scheme !== 'Basic' ||
      id !== this.clientId ||
      secret !== this.clientSecret
    ) {
      return this.json(res, 401, { error: 'invalid_client' })
    }
    const form = new URLSearchParams(await readBody(req))
    const entry = this.codes.get(form.get('code'))
    if (!entry || form.get('grant_type') !== 'authorization_code') {
      return this.json(res, 400, { error: 'invalid_grant' })
    }
    this.codes.delete(form.get('code'))
    const challenge = crypto
      .createHash('sha256')
      .update(form.get('code_verifier') || '')
      .digest('base64url')
    if (challenge !== entry.codeChallenge) {
      return this.json(res, 400, {
        error: 'invalid_grant',
        error_description: 'PKCE verification failed',
      })
    }

    const idToken = await new SignJWT({ ...entry.claims, nonce: entry.nonce })
      .setProtectedHeader({ alg: 'RS256', kid: KEY_ID })
      .setIssuer(this.issuer)
      .setAudience(this.clientId)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(
        entry.forgeSignature
          ? (await generateKeyPair('RS256')).privateKey
          : this.keys.privateKey
      )

    const accessToken = crypto.randomBytes(16).toString('hex')
    this.accessTokens = this.accessTokens || new Map()
    this.accessTokens.set(accessToken, entry.claims)
    return this.json(res, 200, {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 300,
      id_token: idToken,
    })
  }

  userinfo(req, res) {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '')
    const claims = this.accessTokens && this.accessTokens.get(token)
    if (!claims) {
      return this.json(res, 401, { error: 'invalid_token' })
    }
    return this.json(res, 200, claims)
  }

  json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', chunk => (data += chunk))
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}
