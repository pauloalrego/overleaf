import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import sinon from 'sinon'
import MockResponse from '../../../../../test/unit/src/helpers/MockResponse.mjs'

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/OidcController.mjs'
)
const errorsPath = path.join(
  import.meta.dirname,
  '../../../app/src/OidcErrors.mjs'
)
const appDir = '../../../../../app/src/Features'

describe('OidcController', function () {
  beforeEach(async function (ctx) {
    // Import after the module registry is reset so error classes match
    ctx.errors = await import(errorsPath)

    ctx.config = {
      enable: true,
      issuer: 'https://idp.example',
      clientId: 'id',
      clientSecret: 'secret',
      providerId: 'oidc',
      providerName: 'SSO',
      scopes: 'openid profile email',
      groupsClaim: 'groups',
      requiredGroup: undefined,
      assumeEmailVerified: false,
    }
    ctx.claims = { sub: 'abc', email: 'alice@lab.org', groups: ['overleaf'] }
    ctx.resolved = { _id: 'user-1', stale: true }
    ctx.freshUser = { _id: 'user-1', fresh: true }

    ctx.OidcConfig = {
      getConfig: sinon.stub().returns(ctx.config),
    }
    ctx.OidcClient = {
      buildAuthorizationUrl: sinon.stub().resolves('https://idp.example/auth'),
      completeCallback: sinon.stub().resolves(ctx.claims),
    }
    ctx.OidcGroupCheck = { hasRequiredGroup: sinon.stub().returns(true) }
    ctx.OidcUserResolver = {
      resolveUser: sinon
        .stub()
        .resolves({ user: ctx.resolved, outcome: 'login' }),
    }
    ctx.AuthenticationController = {
      setAuditInfo: sinon.stub(),
      finishLogin: sinon.stub(),
    }
    ctx.SessionManager = { getLoggedInUserId: sinon.stub().returns(null) }
    ctx.UserGetter = {
      promises: { getUser: sinon.stub().resolves(ctx.freshUser) },
    }
    ctx.UserAuditLogHandler = {
      promises: { addEntry: sinon.stub().resolves() },
    }
    ctx.logger = { warn: sinon.stub(), error: sinon.stub() }

    vi.doMock('../../../app/src/OidcConfig.mjs', () => ({
      default: ctx.OidcConfig,
    }))
    vi.doMock('../../../app/src/OidcClient.mjs', () => ctx.OidcClient)
    vi.doMock('../../../app/src/OidcGroupCheck.mjs', () => ctx.OidcGroupCheck)
    vi.doMock(
      '../../../app/src/OidcUserResolver.mjs',
      () => ctx.OidcUserResolver
    )
    vi.doMock(`${appDir}/Authentication/AuthenticationController.mjs`, () => ({
      default: ctx.AuthenticationController,
    }))
    vi.doMock(`${appDir}/Authentication/SessionManager.mjs`, () => ({
      default: ctx.SessionManager,
    }))
    vi.doMock(`${appDir}/User/UserGetter.mjs`, () => ({
      default: ctx.UserGetter,
    }))
    vi.doMock(`${appDir}/User/UserAuditLogHandler.mjs`, () => ({
      default: ctx.UserAuditLogHandler,
    }))
    vi.doMock('@overleaf/logger', () => ({ default: ctx.logger }))

    ctx.OidcController = (await import(modulePath)).default
    ctx.req = { session: {}, ip: '1.2.3.4', query: {} }
    ctx.res = new MockResponse(vi)
    ctx.next = sinon.stub()
  })

  describe('start', function () {
    it('redirects to the authorization url', async function (ctx) {
      await ctx.OidcController.start(ctx.req, ctx.res)
      sinon.assert.calledWith(
        ctx.OidcClient.buildAuthorizationUrl,
        ctx.req,
        ctx.config
      )
      expect(ctx.res.redirectedTo).to.equal('https://idp.example/auth')
    })

    it('redirects a logged-in user to /project', async function (ctx) {
      ctx.SessionManager.getLoggedInUserId.returns('user-1')
      await ctx.OidcController.start(ctx.req, ctx.res)
      expect(ctx.res.redirectedTo).to.equal('/project')
      expect(ctx.OidcClient.buildAuthorizationUrl.called).to.equal(false)
    })

    it('renders the error page with 502 when the provider is unreachable', async function (ctx) {
      ctx.OidcClient.buildAuthorizationUrl.rejects(new Error('ECONNREFUSED'))
      await ctx.OidcController.start(ctx.req, ctx.res)
      expect(ctx.res.statusCode).to.equal(502)
      expect(ctx.res.rendered).to.equal(true)
      expect(ctx.res.renderedVariables.messageKey).to.equal('oidc_login_error')
      expect(ctx.res.redirected).to.not.equal(true)
      expect(ctx.logger.error.called).to.equal(true)
    })
  })

  describe('callback', function () {
    it('resolves the user and hands the re-fetched user to finishLogin', async function (ctx) {
      await ctx.OidcController.callback(ctx.req, ctx.res, ctx.next)
      sinon.assert.calledWith(
        ctx.OidcClient.completeCallback,
        ctx.req,
        ctx.config
      )
      sinon.assert.calledWith(ctx.OidcUserResolver.resolveUser, ctx.claims, {
        providerId: 'oidc',
        assumeEmailVerified: false,
      })
      sinon.assert.calledWith(ctx.UserGetter.promises.getUser, 'user-1')
      sinon.assert.calledOnce(ctx.AuthenticationController.finishLogin)
      sinon.assert.calledWith(
        ctx.AuthenticationController.finishLogin,
        ctx.freshUser,
        ctx.req,
        ctx.res,
        ctx.next
      )
    })

    it('sets the audit method before finishLogin', async function (ctx) {
      await ctx.OidcController.callback(ctx.req, ctx.res, ctx.next)
      sinon.assert.calledWith(
        ctx.AuthenticationController.setAuditInfo,
        ctx.req,
        {
          method: 'OIDC login',
        }
      )
      sinon.assert.callOrder(
        ctx.AuthenticationController.setAuditInfo,
        ctx.AuthenticationController.finishLogin
      )
    })

    it('does not write an audit entry for a plain login', async function (ctx) {
      await ctx.OidcController.callback(ctx.req, ctx.res, ctx.next)
      expect(ctx.UserAuditLogHandler.promises.addEntry.called).to.equal(false)
    })

    for (const outcome of ['linked', 'created']) {
      it(`writes a link-sso audit entry when the outcome is ${outcome}`, async function (ctx) {
        ctx.OidcUserResolver.resolveUser.resolves({
          user: ctx.resolved,
          outcome,
        })
        await ctx.OidcController.callback(ctx.req, ctx.res, ctx.next)
        sinon.assert.calledWith(
          ctx.UserAuditLogHandler.promises.addEntry,
          'user-1',
          'link-sso',
          'user-1',
          '1.2.3.4',
          { providerId: 'oidc' }
        )
        sinon.assert.calledOnce(ctx.AuthenticationController.finishLogin)
      })
    }

    it('passes a suspended user on to finishLogin', async function (ctx) {
      ctx.UserGetter.promises.getUser.resolves({
        _id: 'user-1',
        suspended: true,
      })
      await ctx.OidcController.callback(ctx.req, ctx.res, ctx.next)
      sinon.assert.calledOnce(ctx.AuthenticationController.finishLogin)
      expect(
        ctx.AuthenticationController.finishLogin.firstCall.args[0].suspended
      ).to.equal(true)
    })

    it('rejects with 403 and never logs in when the group is missing', async function (ctx) {
      ctx.config.requiredGroup = 'overleaf'
      ctx.OidcGroupCheck.hasRequiredGroup.returns(false)
      await ctx.OidcController.callback(ctx.req, ctx.res, ctx.next)
      sinon.assert.calledWith(ctx.OidcGroupCheck.hasRequiredGroup, ctx.claims, {
        groupsClaim: 'groups',
        requiredGroup: 'overleaf',
      })
      expect(ctx.res.statusCode).to.equal(403)
      expect(ctx.res.renderedVariables.messageKey).to.equal(
        'oidc_group_required'
      )
      expect(ctx.OidcUserResolver.resolveUser.called).to.equal(false)
      expect(ctx.AuthenticationController.finishLogin.called).to.equal(false)
    })

    it('skips the group check when no group is required', async function (ctx) {
      await ctx.OidcController.callback(ctx.req, ctx.res, ctx.next)
      expect(ctx.OidcGroupCheck.hasRequiredGroup.called).to.equal(false)
    })

    const cases = [
      ['OidcNoEmailError', 403, 'oidc_login_error'],
      ['OidcEmailUnverifiedError', 403, 'oidc_email_unverified'],
      ['OidcIdentityConflictError', 403, 'oidc_account_conflict'],
      ['OidcCallbackError', 400, 'oidc_login_error'],
    ]
    for (const [errorName, status, messageKey] of cases) {
      it(`renders ${messageKey} with ${status} for ${errorName}`, async function (ctx) {
        const err = new ctx.errors[errorName]('boom')
        if (errorName === 'OidcCallbackError') {
          ctx.OidcClient.completeCallback.rejects(err)
        } else {
          ctx.OidcUserResolver.resolveUser.rejects(err)
        }
        await ctx.OidcController.callback(ctx.req, ctx.res, ctx.next)
        expect(ctx.res.statusCode).to.equal(status)
        expect(ctx.res.rendered).to.equal(true)
        expect(ctx.res.renderedVariables.messageKey).to.equal(messageKey)
        expect(ctx.AuthenticationController.finishLogin.called).to.equal(false)
        expect(ctx.next.called).to.equal(false)
      })
    }

    it('forwards unexpected errors to next', async function (ctx) {
      const err = new Error('db down')
      ctx.OidcUserResolver.resolveUser.rejects(err)
      await ctx.OidcController.callback(ctx.req, ctx.res, ctx.next)
      sinon.assert.calledWith(ctx.next, err)
      expect(ctx.res.rendered).to.not.equal(true)
    })

    it('forwards an audit log failure to next without logging in', async function (ctx) {
      const err = new Error('mongo')
      ctx.OidcUserResolver.resolveUser.resolves({
        user: ctx.resolved,
        outcome: 'linked',
      })
      ctx.UserAuditLogHandler.promises.addEntry.rejects(err)
      await ctx.OidcController.callback(ctx.req, ctx.res, ctx.next)
      sinon.assert.calledWith(ctx.next, err)
      expect(ctx.AuthenticationController.finishLogin.called).to.equal(false)
    })
  })
})
