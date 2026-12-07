import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import sinon from 'sinon'

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/OidcRouter.mjs'
)
const authPath =
  '../../../../../app/src/Features/Authentication/AuthenticationController.mjs'

describe('OidcRouter', function () {
  beforeEach(async function (ctx) {
    ctx.OidcConfig = { getConfig: sinon.stub().returns({ enable: true }) }
    ctx.OidcController = { start: sinon.stub(), callback: sinon.stub() }
    ctx.AuthenticationController = {
      addEndpointToLoginWhitelist: sinon.stub(),
    }
    ctx.webRouter = { get: sinon.stub() }

    vi.doMock('../../../app/src/OidcConfig.mjs', () => ({
      default: ctx.OidcConfig,
    }))
    vi.doMock('../../../app/src/OidcController.mjs', () => ({
      default: ctx.OidcController,
    }))
    vi.doMock(authPath, () => ({ default: ctx.AuthenticationController }))
    vi.doMock('@overleaf/logger', () => ({ default: { debug: sinon.stub() } }))

    ctx.OidcRouter = (await import(modulePath)).default
  })

  it('registers and whitelists both routes when OIDC is enabled', function (ctx) {
    ctx.OidcRouter.apply(ctx.webRouter)
    sinon.assert.calledWith(
      ctx.webRouter.get,
      '/auth/oidc',
      ctx.OidcController.start
    )
    sinon.assert.calledWith(
      ctx.webRouter.get,
      '/auth/oidc/callback',
      ctx.OidcController.callback
    )
    sinon.assert.calledWith(
      ctx.AuthenticationController.addEndpointToLoginWhitelist,
      '/auth/oidc'
    )
    sinon.assert.calledWith(
      ctx.AuthenticationController.addEndpointToLoginWhitelist,
      '/auth/oidc/callback'
    )
  })

  it('is inert when OIDC is disabled', function (ctx) {
    ctx.OidcConfig.getConfig.returns(null)
    ctx.OidcRouter.apply(ctx.webRouter)
    expect(ctx.webRouter.get.called).to.equal(false)
    expect(
      ctx.AuthenticationController.addEndpointToLoginWhitelist.called
    ).to.equal(false)
  })
})
