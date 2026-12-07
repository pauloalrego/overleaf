import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import sinon from 'sinon'

const modulePath = path.join(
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
    json(body) {
      res.body = body
      return res
    },
  }
  return res
}

describe('OidcLoginGuard', function () {
  beforeEach(async function (ctx) {
    ctx.OidcConfig = { getConfig: sinon.stub().returns({ enable: true }) }
    vi.doMock('../../../app/src/OidcConfig.mjs', () => ({
      default: ctx.OidcConfig,
    }))
    ctx.AuthenticationController = {
      getAuditInfo: sinon.stub().callsFake(req => req.__authAuditInfo || {}),
    }
    vi.doMock(
      '../../../../../app/src/Features/Authentication/AuthenticationController.mjs',
      () => ({ default: ctx.AuthenticationController })
    )
    ctx.OidcLoginGuard = (await import(modulePath)).default
    ctx.res = makeRes()
    ctx.next = sinon.stub()
  })

  describe('isLocalAdmin', function () {
    it('is true for a user flagged isAdmin, without adminPrivilegeAvailable', function (ctx) {
      // Settings.adminPrivilegeAvailable is false by default in Overleaf CE;
      // the check must not depend on it
      expect(ctx.OidcLoginGuard.isLocalAdmin({ isAdmin: true })).to.equal(true)
    })

    it('is false when isAdmin is missing or false', function (ctx) {
      expect(ctx.OidcLoginGuard.isLocalAdmin({})).to.equal(false)
      expect(ctx.OidcLoginGuard.isLocalAdmin({ isAdmin: false })).to.equal(
        false
      )
    })

    it('is false for a null user', function (ctx) {
      expect(ctx.OidcLoginGuard.isLocalAdmin(null)).to.equal(false)
    })
  })

  describe('passwordLogin("login")', function () {
    it('refuses with 403 JSON and never reaches the next handler when OIDC is on', function (ctx) {
      ctx.OidcLoginGuard.passwordLogin('login')({}, ctx.res, ctx.next)
      expect(ctx.res.statusCode).to.equal(403)
      expect(ctx.res.body.message.type).to.equal('error')
      expect(ctx.res.body.message.text).to.be.a('string').and.not.empty
      sinon.assert.notCalled(ctx.next)
    })

    it('passes through untouched when OIDC is off', function (ctx) {
      ctx.OidcConfig.getConfig.returns(null)
      ctx.OidcLoginGuard.passwordLogin('login')({}, ctx.res, ctx.next)
      sinon.assert.calledOnceWithExactly(ctx.next)
      expect(ctx.res.body).to.equal(undefined)
      expect(ctx.res.statusCode).to.equal(200)
    })
  })

  describe('passwordLogin("legacy") and the preFinishLogin hook', function () {
    it('lets the request through and flags it when OIDC is on', function (ctx) {
      const req = {}
      ctx.OidcLoginGuard.passwordLogin('legacy')(req, ctx.res, ctx.next)
      sinon.assert.calledOnceWithExactly(ctx.next)
      expect(ctx.res.body).to.equal(undefined)
      expect(req.oidcLegacyPasswordLogin).to.equal(true)
    })

    it('does not flag the request when OIDC is off', function (ctx) {
      ctx.OidcConfig.getConfig.returns(null)
      const req = {}
      ctx.OidcLoginGuard.passwordLogin('legacy')(req, ctx.res, ctx.next)
      sinon.assert.calledOnce(ctx.next)
      expect(req.oidcLegacyPasswordLogin).to.equal(undefined)
    })

    it('rejects an unknown kind', function (ctx) {
      expect(() => ctx.OidcLoginGuard.passwordLogin('other')).to.throw()
    })

    it('lets an admin finish the login', async function (ctx) {
      const result = await ctx.OidcLoginGuard.preFinishLogin(
        { oidcLegacyPasswordLogin: true },
        ctx.res,
        { _id: 'u1', isAdmin: true }
      )
      expect(result).to.equal(undefined)
      expect(ctx.res.body).to.equal(undefined)
    })

    it('refuses a non-admin with 403 and stops the login before any session exists', async function (ctx) {
      const req = {
        oidcLegacyPasswordLogin: true,
        login: sinon.stub(),
        session: {},
      }
      const result = await ctx.OidcLoginGuard.preFinishLogin(req, ctx.res, {
        _id: 'u2',
        isAdmin: false,
      })
      expect(result).to.deep.equal({ doNotFinish: true })
      expect(ctx.res.statusCode).to.equal(403)
      expect(ctx.res.body.message.type).to.equal('error')
      sinon.assert.notCalled(req.login)
      expect(req.session).to.deep.equal({})
    })

    it('ignores requests that did not come through the legacy route', async function (ctx) {
      const result = await ctx.OidcLoginGuard.preFinishLogin({}, ctx.res, {
        _id: 'u2',
      })
      expect(result).to.equal(undefined)
      expect(ctx.res.body).to.equal(undefined)
    })

    it('ignores logins when OIDC is off', async function (ctx) {
      ctx.OidcConfig.getConfig.returns(null)
      const result = await ctx.OidcLoginGuard.preFinishLogin(
        { oidcLegacyPasswordLogin: true },
        ctx.res,
        { _id: 'u2' }
      )
      expect(result).to.equal(undefined)
      expect(ctx.res.body).to.equal(undefined)
    })
  })

  describe('preFinishLogin deny-by-default for password methods', function () {
    function reqWithMethod(method) {
      return { __authAuditInfo: method ? { method } : {}, login: sinon.stub() }
    }

    it('lists the password-based audit methods', function (ctx) {
      expect(ctx.OidcLoginGuard.PASSWORD_AUDIT_METHODS).to.include.members([
        'Password login',
        'Password reset, set new password',
      ])
    })

    for (const method of [
      'Password login',
      'Password reset, set new password',
    ]) {
      it(`refuses a non-admin finishing "${method}" without the legacy flag`, async function (ctx) {
        const req = reqWithMethod(method)
        const result = await ctx.OidcLoginGuard.preFinishLogin(req, ctx.res, {
          _id: 'u2',
          isAdmin: false,
        })
        expect(result).to.deep.equal({ doNotFinish: true })
        expect(ctx.res.statusCode).to.equal(403)
        expect(ctx.res.body.message.type).to.equal('error')
      })

      it(`lets an admin finish "${method}"`, async function (ctx) {
        const result = await ctx.OidcLoginGuard.preFinishLogin(
          reqWithMethod(method),
          ctx.res,
          { _id: 'u1', isAdmin: true }
        )
        expect(result).to.equal(undefined)
        expect(ctx.res.body).to.equal(undefined)
      })
    }

    it('never blocks an OIDC login', async function (ctx) {
      const result = await ctx.OidcLoginGuard.preFinishLogin(
        reqWithMethod('OIDC login'),
        ctx.res,
        { _id: 'u2', isAdmin: false }
      )
      expect(result).to.equal(undefined)
      expect(ctx.res.body).to.equal(undefined)
    })

    it('does not block when the audit method is absent or unknown', async function (ctx) {
      for (const req of [reqWithMethod(), reqWithMethod('Registration'), {}]) {
        const result = await ctx.OidcLoginGuard.preFinishLogin(req, ctx.res, {
          _id: 'u2',
        })
        expect(result).to.equal(undefined)
      }
      expect(ctx.res.body).to.equal(undefined)
    })

    it('does not block password methods when OIDC is off', async function (ctx) {
      ctx.OidcConfig.getConfig.returns(null)
      const result = await ctx.OidcLoginGuard.preFinishLogin(
        reqWithMethod('Password login'),
        ctx.res,
        { _id: 'u2' }
      )
      expect(result).to.equal(undefined)
      expect(ctx.res.body).to.equal(undefined)
    })

    it('fails toward refusing when the user is missing on a password method', async function (ctx) {
      const result = await ctx.OidcLoginGuard.preFinishLogin(
        reqWithMethod('Password login'),
        ctx.res,
        undefined
      )
      expect(result).to.deep.equal({ doNotFinish: true })
    })
  })
})
