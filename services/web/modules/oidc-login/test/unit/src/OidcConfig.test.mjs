import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import sinon from 'sinon'

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/OidcConfig.mjs'
)

describe('OidcConfig', function () {
  beforeEach(async function (ctx) {
    vi.doMock('@overleaf/settings', () => ({ default: (ctx.settings = {}) }))
    ctx.OidcConfig = (await import(modulePath)).default
  })

  describe('getConfig', function () {
    it('returns null when oidc is disabled', function (ctx) {
      expect(ctx.OidcConfig.getConfig({ oidc: { enable: false } })).to.equal(
        null
      )
    })

    it('returns null when oidc settings are missing', function (ctx) {
      expect(ctx.OidcConfig.getConfig({})).to.equal(null)
    })

    it('uses the global settings by default', function (ctx) {
      ctx.settings.oidc = { enable: true, issuer: 'https://idp.example.com' }
      expect(ctx.OidcConfig.getConfig().issuer).to.equal(
        'https://idp.example.com'
      )
    })

    it('returns the config with defaults applied when enabled', function (ctx) {
      const config = ctx.OidcConfig.getConfig({
        oidc: {
          enable: true,
          issuer: 'https://idp.example.com',
          clientId: 'client',
          clientSecret: 'secret',
        },
      })
      expect(config).to.deep.equal({
        enable: true,
        issuer: 'https://idp.example.com',
        clientId: 'client',
        clientSecret: 'secret',
        providerId: 'oidc',
        providerName: 'SSO',
        scopes: 'openid profile email',
        groupsClaim: 'groups',
        requiredGroup: undefined,
        passwordUrl: undefined,
        assumeEmailVerified: false,
      })
    })

    it('keeps explicit values', function (ctx) {
      const config = ctx.OidcConfig.getConfig({
        oidc: {
          enable: true,
          issuer: 'https://idp.example.com',
          clientId: 'client',
          providerId: 'authentik',
          providerName: 'Authentik',
          scopes: 'openid groups',
          groupsClaim: 'roles',
          requiredGroup: 'overleaf',
          passwordUrl: 'https://idp.example.com/if/user/',
          assumeEmailVerified: true,
        },
      })
      expect(config.providerId).to.equal('authentik')
      expect(config.providerName).to.equal('Authentik')
      expect(config.scopes).to.equal('openid groups')
      expect(config.groupsClaim).to.equal('roles')
      expect(config.requiredGroup).to.equal('overleaf')
      expect(config.passwordUrl).to.equal('https://idp.example.com/if/user/')
      expect(config.assumeEmailVerified).to.equal(true)
    })
  })

  describe('warnIfNoGroup', function () {
    beforeEach(function (ctx) {
      ctx.logger = { warn: sinon.stub() }
    })

    it('warns once when requiredGroup is unset', function (ctx) {
      ctx.OidcConfig.warnIfNoGroup({ requiredGroup: undefined }, ctx.logger)
      expect(ctx.logger.warn.callCount).to.equal(1)
    })

    it('does not warn when requiredGroup is set', function (ctx) {
      ctx.OidcConfig.warnIfNoGroup({ requiredGroup: 'overleaf' }, ctx.logger)
      expect(ctx.logger.warn.called).to.equal(false)
    })
  })
})
