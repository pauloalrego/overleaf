import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const modulePath =
  '../../../../app/src/Features/PasswordReset/PasswordResetRouter.mjs'

describe('PasswordResetRouter', function () {
  beforeEach(async function (ctx) {
    ctx.Modules = {
      middleware: sinon.stub().callsFake(async name => [`module:${name}`]),
    }
    vi.doMock('../../../../app/src/infrastructure/Modules', () => ({
      default: ctx.Modules,
    }))
    vi.doMock(
      '../../../../app/src/Features/PasswordReset/PasswordResetController',
      () => ({
        default: {
          renderRequestResetForm: 'renderRequestResetForm',
          requestReset: 'requestReset',
          renderSetPasswordForm: 'renderSetPasswordForm',
          setNewUserPassword: 'setNewUserPassword',
        },
      })
    )
    vi.doMock(
      '../../../../app/src/Features/Authentication/AuthenticationController',
      () => ({ default: { addEndpointToLoginWhitelist: sinon.stub() } })
    )
    vi.doMock('../../../../app/src/Features/Captcha/CaptchaMiddleware', () => ({
      default: { validateCaptcha: sinon.stub().returns('captcha') },
    }))
    vi.doMock('../../../../app/src/infrastructure/RateLimiter', () => ({
      RateLimiter: class {},
    }))
    vi.doMock(
      '../../../../app/src/Features/Security/RateLimiterMiddleware',
      () => ({ default: { rateLimit: sinon.stub().returns('rateLimit') } })
    )
    ctx.PasswordResetRouter = (await import(modulePath)).default
    ctx.routes = {}
    const record =
      method =>
      (path, ...handlers) => {
        ctx.routes[`${method} ${path}`] = handlers.flat()
      }
    ctx.webRouter = { get: record('GET'), post: record('POST') }
    await ctx.PasswordResetRouter.apply(ctx.webRouter)
  })

  it('puts the module page guard first on the GET reset and set routes', function (ctx) {
    expect(ctx.routes['GET /user/password/reset']).to.deep.equal([
      'module:passwordResetPageGuard',
      'renderRequestResetForm',
    ])
    expect(ctx.routes['GET /user/password/set'][0]).to.equal(
      'module:passwordResetPageGuard'
    )
  })

  it('puts the module submit guard first on the POST reset and set routes', function (ctx) {
    expect(ctx.routes['POST /user/password/reset'][0]).to.equal(
      'module:passwordResetSubmitGuard'
    )
    expect(ctx.routes['POST /user/password/set']).to.deep.equal([
      'module:passwordResetSubmitGuard',
      'rateLimit',
      'setNewUserPassword',
    ])
  })

  it('registers the routes unchanged when no module provides a guard', async function (ctx) {
    ctx.Modules.middleware.resolves([])
    ctx.routes = {}
    await ctx.PasswordResetRouter.apply(ctx.webRouter)
    expect(ctx.routes['GET /user/password/reset']).to.deep.equal([
      'renderRequestResetForm',
    ])
  })
})
