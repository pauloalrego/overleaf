import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import sinon from 'sinon'

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/OidcClient.mjs'
)
const errorsPath = path.join(
  import.meta.dirname,
  '../../../app/src/OidcErrors.mjs'
)

const CONFIG = {
  issuer: 'https://sso.example.org/application/o/overleaf/',
  clientId: 'overleaf',
  clientSecret: 'shh',
  scopes: 'openid profile email groups',
}

describe('OidcClient', function () {
  beforeEach(async function (ctx) {
    // Import after the module registry is reset so that error classes are the
    // same instances the client sees.
    ctx.OidcCallbackError = (await import(errorsPath)).OidcCallbackError

    const actual = await vi.importActual('openid-client')
    ctx.oidcConfiguration = new actual.Configuration(
      {
        issuer: CONFIG.issuer,
        authorization_endpoint: 'https://sso.example.org/authorize/',
        token_endpoint: 'https://sso.example.org/token/',
      },
      CONFIG.clientId
    )
    ctx.client = {
      ...actual,
      discovery: sinon.stub().resolves(ctx.oidcConfiguration),
      enableNonRepudiationChecks: sinon.spy(actual.enableNonRepudiationChecks),
      authorizationCodeGrant: sinon.stub().resolves({
        claims: () => ({ sub: 'abc', email: 'alice@lab.org' }),
        access_token: 'at',
      }),
      fetchUserInfo: sinon.stub().resolves({ sub: 'abc', groups: ['lab'] }),
    }
    vi.doMock('openid-client', () => ctx.client)
    vi.doMock('@overleaf/settings', () => ({
      default: { siteUrl: 'https://overleaf.example.org/' },
    }))

    const OidcClient = await import(modulePath)
    ctx.buildAuthorizationUrl = OidcClient.buildAuthorizationUrl
    ctx.completeCallback = OidcClient.completeCallback

    ctx.req = (query = {}, oidc) => ({ session: { oidc }, query })
  })

  describe('buildAuthorizationUrl', function () {
    it('builds a PKCE authorization-code URL and stores the checks in the session', async function (ctx) {
      const req = ctx.req()
      const url = new URL(await ctx.buildAuthorizationUrl(req, CONFIG))
      const params = url.searchParams
      expect(url.origin + url.pathname).toBe(
        'https://sso.example.org/authorize/'
      )
      expect(params.get('response_type')).toBe('code')
      expect(params.get('client_id')).toBe('overleaf')
      expect(params.get('scope')).toBe('openid profile email groups')
      expect(params.get('redirect_uri')).toBe(
        'https://overleaf.example.org/auth/oidc/callback'
      )
      expect(params.get('code_challenge_method')).toBe('S256')
      expect(params.get('code_challenge')).toBeTruthy()
      expect(req.session.oidc.state).toBeTruthy()
      expect(params.get('state')).toBe(req.session.oidc.state)
      expect(req.session.oidc.nonce).toBeTruthy()
      expect(params.get('nonce')).toBe(req.session.oidc.nonce)
      expect(req.session.oidc.codeVerifier).toBeTruthy()
      expect(Object.keys(req.session)).toEqual(['oidc'])
    })

    it('does not reuse state between requests', async function (ctx) {
      const a = ctx.req()
      const b = ctx.req()
      await ctx.buildAuthorizationUrl(a, CONFIG)
      await ctx.buildAuthorizationUrl(b, CONFIG)
      expect(a.session.oidc.state).not.toBe(b.session.oidc.state)
    })

    it('enables ID-token signature checks on the discovered configuration', async function (ctx) {
      await ctx.buildAuthorizationUrl(ctx.req(), CONFIG)
      await ctx.buildAuthorizationUrl(ctx.req(), CONFIG)
      expect(ctx.client.enableNonRepudiationChecks).to.have.been.calledOnceWith(
        ctx.oidcConfiguration
      )
    })

    it('caches discovery per issuer', async function (ctx) {
      await ctx.buildAuthorizationUrl(ctx.req(), CONFIG)
      await ctx.buildAuthorizationUrl(ctx.req(), CONFIG)
      expect(ctx.client.discovery.callCount).toBe(1)
      expect(ctx.client.discovery.firstCall.args[0].href).toBe(CONFIG.issuer)
    })

    it('does not cache a failed discovery', async function (ctx) {
      ctx.client.discovery.onFirstCall().rejects(new Error('idp down'))
      await expect(
        ctx.buildAuthorizationUrl(ctx.req(), CONFIG)
      ).to.be.rejectedWith('idp down')
      await ctx.buildAuthorizationUrl(ctx.req(), CONFIG)
      expect(ctx.client.discovery.callCount).toBe(2)
    })
  })

  describe('completeCallback', function () {
    const STORED = { state: 's1', nonce: 'n1', codeVerifier: 'v1' }

    it('returns the ID-token claims merged with userinfo claims', async function (ctx) {
      const req = ctx.req({ code: 'c', state: 's1' }, { ...STORED })
      const claims = await ctx.completeCallback(req, CONFIG)
      expect(claims).toEqual({
        sub: 'abc',
        email: 'alice@lab.org',
        groups: ['lab'],
      })
      const [, currentUrl, checks] =
        ctx.client.authorizationCodeGrant.firstCall.args
      expect(currentUrl.href).toBe(
        'https://overleaf.example.org/auth/oidc/callback?code=c&state=s1'
      )
      expect(checks).toEqual({
        pkceCodeVerifier: 'v1',
        expectedNonce: 'n1',
        expectedState: 's1',
      })
      expect(ctx.client.fetchUserInfo.firstCall.args.slice(1)).toEqual([
        'at',
        'abc',
      ])
    })

    it('clears req.session.oidc so the callback is single use', async function (ctx) {
      const req = ctx.req({ code: 'c', state: 's1' }, { ...STORED })
      await ctx.completeCallback(req, CONFIG)
      expect(req.session.oidc).toBeUndefined()
    })

    it('clears req.session.oidc even when the exchange fails', async function (ctx) {
      ctx.client.authorizationCodeGrant.rejects(new Error('bad code'))
      const req = ctx.req({ code: 'c', state: 's1' }, { ...STORED })
      await expect(ctx.completeCallback(req, CONFIG)).to.be.rejected
      expect(req.session.oidc).toBeUndefined()
    })

    it('rejects when there is no OIDC session value', async function (ctx) {
      const req = ctx.req({ code: 'c', state: 's1' })
      await expect(ctx.completeCallback(req, CONFIG)).to.be.rejectedWith(
        ctx.OidcCallbackError
      )
      expect(ctx.client.authorizationCodeGrant.called).toBe(false)
    })

    it('rejects when the state does not match', async function (ctx) {
      const req = ctx.req({ code: 'c', state: 'other' }, { ...STORED })
      await expect(ctx.completeCallback(req, CONFIG)).to.be.rejectedWith(
        ctx.OidcCallbackError
      )
      expect(ctx.client.authorizationCodeGrant.called).toBe(false)
      expect(req.session.oidc).toBeUndefined()
    })

    it('rejects when the identity provider returned an error', async function (ctx) {
      const req = ctx.req(
        { error: 'access_denied', state: 's1' },
        { ...STORED }
      )
      await expect(ctx.completeCallback(req, CONFIG)).to.be.rejectedWith(
        ctx.OidcCallbackError
      )
      expect(ctx.client.authorizationCodeGrant.called).toBe(false)
      expect(req.session.oidc).toBeUndefined()
    })

    it('wraps a library rejection as the cause', async function (ctx) {
      const cause = new Error('nonce mismatch')
      ctx.client.authorizationCodeGrant.rejects(cause)
      const req = ctx.req({ code: 'c', state: 's1' }, { ...STORED })
      const err = await ctx.completeCallback(req, CONFIG).catch(e => e)
      expect(err).toBeInstanceOf(ctx.OidcCallbackError)
      expect(err.cause).toBe(cause)
    })

    it('ignores userinfo whose sub differs from the ID token', async function (ctx) {
      ctx.client.fetchUserInfo.resolves({ sub: 'mallory', groups: ['admins'] })
      const req = ctx.req({ code: 'c', state: 's1' }, { ...STORED })
      const claims = await ctx.completeCallback(req, CONFIG)
      expect(claims).toEqual({ sub: 'abc', email: 'alice@lab.org' })
    })

    it('ignores userinfo when the endpoint rejects', async function (ctx) {
      ctx.client.fetchUserInfo.rejects(new Error('no userinfo'))
      const req = ctx.req({ code: 'c', state: 's1' }, { ...STORED })
      const claims = await ctx.completeCallback(req, CONFIG)
      expect(claims).toEqual({ sub: 'abc', email: 'alice@lab.org' })
    })

    it('rejects when the token response has no ID token', async function (ctx) {
      ctx.client.authorizationCodeGrant.resolves({
        claims: () => undefined,
        access_token: 'at',
      })
      const req = ctx.req({ code: 'c', state: 's1' }, { ...STORED })
      await expect(ctx.completeCallback(req, CONFIG)).to.be.rejectedWith(
        ctx.OidcCallbackError
      )
    })
  })
})
