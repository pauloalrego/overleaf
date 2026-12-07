import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import sinon from 'sinon'

const modulePath = path.join(import.meta.dirname, '../../../index.mjs')

describe('oidc-login module', function () {
  beforeEach(async function (ctx) {
    ctx.preFinishLogin = sinon.stub()
    ctx.passwordLogin = sinon.stub().callsFake(kind => `login:${kind}`)
    ctx.passwordReset = sinon.stub().callsFake(kind => `reset:${kind}`)

    vi.doMock('@overleaf/logger', () => ({ default: { warn: sinon.stub() } }))
    vi.doMock('../../../app/src/OidcConfig.mjs', () => ({
      default: {
        getConfig: sinon.stub().returns(null),
        warnIfNoGroup: sinon.stub(),
      },
    }))
    vi.doMock('../../../app/src/OidcRouter.mjs', () => ({
      default: { apply: sinon.stub() },
    }))
    vi.doMock('../../../app/src/OidcLoginGuard.mjs', () => ({
      default: {
        preFinishLogin: ctx.preFinishLogin,
        passwordLogin: ctx.passwordLogin,
      },
    }))
    vi.doMock('../../../app/src/OidcPasswordResetGuard.mjs', () => ({
      default: { passwordReset: ctx.passwordReset },
    }))

    ctx.OidcModule = (await import(modulePath)).default
  })

  it('registers the preFinishLogin hook from the login guard', function (ctx) {
    expect(ctx.OidcModule.hooks.promises.preFinishLogin).to.equal(
      ctx.preFinishLogin
    )
  })

  it('exposes the password guards used by the core routes', function (ctx) {
    expect(ctx.OidcModule.middleware).to.deep.equal({
      passwordLoginGuard: 'login:login',
      legacyPasswordLoginGuard: 'login:legacy',
      passwordResetPageGuard: 'reset:page',
      passwordResetSubmitGuard: 'reset:submit',
    })
  })
})
