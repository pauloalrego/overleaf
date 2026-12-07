import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import sinon from 'sinon'

// Drives the REAL AuthenticationController._finishLoginAsync with the REAL
// preFinishLogin guard wired in through a fake hook dispatcher, to prove that
// a refused login never gets a session, an audit entry or a redirect.

const CORE = '../../../../../app/src'
const controllerPath = path.join(
  import.meta.dirname,
  '../../../../../app/src/Features/Authentication/AuthenticationController.mjs'
)
const guardPath = path.join(
  import.meta.dirname,
  '../../../app/src/OidcLoginGuard.mjs'
)

function makeRes() {
  const res = {
    statusCode: 200,
    body: undefined,
    status(code) {
      res.statusCode = code
      return res
    },
    json: sinon.stub().callsFake(body => {
      res.body = body
      return res
    }),
    redirect: sinon.stub(),
  }
  return res
}

describe('OidcLoginGuard wired into AuthenticationController.finishLogin', function () {
  beforeEach(async function (ctx) {
    vi.doMock('@overleaf/metrics', () => ({
      default: { inc: sinon.stub(), gauge: sinon.stub() },
    }))
    vi.doMock('@overleaf/settings', () => ({
      default: { siteUrl: 'http://www.foo.bar' },
    }))
    vi.doMock(`${CORE}/Features/Helpers/AdminAuthorizationHelper`, () => ({
      default: { hasAdminAccess: sinon.stub().returns(false) },
    }))
    vi.doMock(`${CORE}/Features/User/UserAuditLogHandler`, () => ({
      default: (ctx.UserAuditLogHandler = {
        promises: { addEntry: sinon.stub().resolves() },
      }),
    }))
    vi.doMock(`${CORE}/Features/Helpers/AsyncFormHelper`, () => ({
      default: (ctx.AsyncFormHelper = { redirect: sinon.stub() }),
    }))
    vi.doMock(`${CORE}/infrastructure/RequestContentTypeDetection`, () => ({
      acceptsJson: sinon.stub().returns(true),
    }))
    vi.doMock(`${CORE}/Features/Authentication/AuthenticationManager`, () => ({
      default: { promises: {} },
    }))
    vi.doMock(`${CORE}/Features/SplitTests/SplitTestHandler`, () => ({
      default: {
        promises: { userMaintenanceOnLogin: sinon.stub().resolves() },
      },
    }))
    vi.doMock(`${CORE}/Features/User/UserUpdater`, () => ({
      default: { updateUser: sinon.stub() },
    }))
    vi.doMock(`${CORE}/Features/Security/LoginRateLimiter`, () => ({
      default: {
        recordSuccessfulLogin: sinon.stub(),
        promises: { recordSuccessfulLogin: sinon.stub() },
      },
    }))
    vi.doMock(`${CORE}/Features/User/UserHandler`, () => ({
      default: { promises: { populateTeamInvites: sinon.stub().resolves() } },
    }))
    vi.doMock(`${CORE}/Features/Analytics/AnalyticsManager`, () => ({
      default: {
        recordEventForMongoUserInBackground: sinon.stub(),
        identifyUser: sinon.stub(),
        getIdsFromSession: sinon.stub().returns({}),
      },
    }))
    vi.doMock(
      `${CORE}/Features/Analytics/AnalyticsRegistrationSourceHelper`,
      () => ({
        default: { clearInbound: sinon.stub(), clearSource: sinon.stub() },
      })
    )
    vi.doMock('passport', () => ({
      default: { authenticate: sinon.stub().returns(sinon.stub()) },
    }))
    vi.doMock(`${CORE}/Features/User/UserSessionsManager`, () => ({
      default: { trackSession: sinon.stub() },
    }))
    vi.doMock(`${CORE}/Features/Notifications/NotificationsBuilder`, () => ({
      default: {
        ipMatcherAffiliation: sinon.stub().returns({ create: sinon.stub() }),
      },
    }))
    vi.doMock(`${CORE}/models/User`, () => ({ default: { User: {} } }))
    vi.doMock(`${CORE}/Features/Helpers/UrlHelper`, () => ({
      default: { getSafeRedirectPath: sinon.stub().returnsArg(0) },
    }))
    vi.doMock(`${CORE}/Features/Authentication/SessionManager`, () => ({
      default: {},
    }))
    ctx.OidcConfig = { getConfig: sinon.stub().returns({ enable: true }) }
    vi.doMock('../../../app/src/OidcConfig.mjs', () => ({
      default: ctx.OidcConfig,
    }))

    // The hook dispatcher hands the guard's own result back, like Modules does
    ctx.hooksFire = sinon
      .stub()
      .callsFake(async (name, ...args) =>
        name === 'preFinishLogin'
          ? [await ctx.Guard.preFinishLogin(...args)]
          : []
      )
    vi.doMock(`${CORE}/infrastructure/Modules`, () => ({
      default: { promises: { hooks: { fire: ctx.hooksFire } } },
    }))
    ctx.AuthenticationController = (await import(controllerPath)).default
    ctx.Guard = (await import(guardPath)).default
    ctx.AuthenticationController.getRedirectFromSession = sinon
      .stub()
      .returns('/some/page')
    ctx.AuthenticationController._clearRedirectFromSession = sinon.stub()

    ctx.req = {
      ip: '1.2.3.4',
      sessionID: 'sid',
      session: { analyticsId: 'abc' },
      logger: { addFields: sinon.stub() },
      login: sinon.stub().yields(null),
    }
    ctx.req.session.destroy = sinon.stub().yields(null)
    ctx.req.session.save = sinon.stub().yields(null)
    ctx.req.sessionStore = { generate: sinon.stub() }
    ctx.res = makeRes()
  })

  function expectNoSession(ctx) {
    expect(ctx.res.statusCode).to.equal(403)
    expect(ctx.res.body.message.type).to.equal('error')
    sinon.assert.notCalled(ctx.req.login)
    sinon.assert.notCalled(ctx.UserAuditLogHandler.promises.addEntry)
    sinon.assert.notCalled(ctx.AsyncFormHelper.redirect)
    sinon.assert.notCalled(ctx.res.redirect)
  }

  function expectSession(ctx) {
    expect(ctx.res.body).to.equal(undefined)
    sinon.assert.calledOnce(ctx.req.login)
    sinon.assert.calledOnce(ctx.UserAuditLogHandler.promises.addEntry)
    sinon.assert.calledOnce(ctx.AsyncFormHelper.redirect)
  }

  for (const method of ['Password login', 'Password reset, set new password']) {
    it(`creates no session for a non-admin finishing "${method}"`, async function (ctx) {
      ctx.AuthenticationController.setAuditInfo(ctx.req, { method })
      await ctx.AuthenticationController.promises.finishLogin(
        { _id: 'u2', isAdmin: false },
        ctx.req,
        ctx.res
      )
      sinon.assert.calledWith(ctx.hooksFire, 'preFinishLogin')
      expectNoSession(ctx)
    })

    it(`still lets an admin finish "${method}"`, async function (ctx) {
      ctx.AuthenticationController.setAuditInfo(ctx.req, { method })
      await ctx.AuthenticationController.promises.finishLogin(
        { _id: 'u1', isAdmin: true },
        ctx.req,
        ctx.res
      )
      expectSession(ctx)
    })
  }

  it('lets a non-admin finish an OIDC login', async function (ctx) {
    ctx.AuthenticationController.setAuditInfo(ctx.req, {
      method: 'OIDC login',
    })
    await ctx.AuthenticationController.promises.finishLogin(
      { _id: 'u2', isAdmin: false },
      ctx.req,
      ctx.res
    )
    expectSession(ctx)
  })

  it('does not interfere when OIDC is off', async function (ctx) {
    ctx.OidcConfig.getConfig.returns(null)
    ctx.AuthenticationController.setAuditInfo(ctx.req, {
      method: 'Password login',
    })
    await ctx.AuthenticationController.promises.finishLogin(
      { _id: 'u2', isAdmin: false },
      ctx.req,
      ctx.res
    )
    expectSession(ctx)
  })
})
