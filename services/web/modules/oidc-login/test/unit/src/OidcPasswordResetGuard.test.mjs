import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import sinon from 'sinon'

const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/OidcPasswordResetGuard.mjs'
)

function makeRes() {
  const res = {
    statusCode: 200,
    body: undefined,
    redirected: undefined,
    status(code) {
      res.statusCode = code
      return res
    },
    json(body) {
      res.body = body
      return res
    },
    redirect(...args) {
      res.redirected = args
      return res
    },
  }
  return res
}

describe('OidcPasswordResetGuard', function () {
  beforeEach(async function (ctx) {
    ctx.config = {
      enable: true,
      passwordUrl: 'https://idp.example.com/if/user/#/settings',
    }
    ctx.OidcConfig = { getConfig: sinon.stub().callsFake(() => ctx.config) }
    vi.doMock('../../../app/src/OidcConfig.mjs', () => ({
      default: ctx.OidcConfig,
    }))
    ctx.Guard = (await import(modulePath)).default
    ctx.res = makeRes()
    ctx.next = sinon.stub()
  })

  describe('passwordReset("page")', function () {
    it('redirects with 302 to the provider password URL when OIDC is on', function (ctx) {
      ctx.Guard.passwordReset('page')({}, ctx.res, ctx.next)
      expect(ctx.res.redirected).to.deep.equal([
        302,
        'https://idp.example.com/if/user/#/settings',
      ])
      sinon.assert.notCalled(ctx.next)
    })

    it('redirects to /login when no password URL is set', function (ctx) {
      ctx.config = { enable: true }
      ctx.Guard.passwordReset('page')({}, ctx.res, ctx.next)
      expect(ctx.res.redirected).to.deep.equal([302, '/login'])
    })

    it('redirects to /login when the password URL is not http(s)', function (ctx) {
      ctx.config = { enable: true, passwordUrl: 'javascript:alert(1)' }
      ctx.Guard.passwordReset('page')({}, ctx.res, ctx.next)
      expect(ctx.res.redirected).to.deep.equal([302, '/login'])
    })

    it('is a no-op when OIDC is off', function (ctx) {
      ctx.config = null
      ctx.Guard.passwordReset('page')({}, ctx.res, ctx.next)
      sinon.assert.calledOnceWithExactly(ctx.next)
      expect(ctx.res.redirected).to.equal(undefined)
      expect(ctx.res.body).to.equal(undefined)
    })
  })

  describe('passwordReset("submit")', function () {
    it('refuses with 403 JSON when OIDC is on', function (ctx) {
      ctx.Guard.passwordReset('submit')({}, ctx.res, ctx.next)
      expect(ctx.res.statusCode).to.equal(403)
      expect(ctx.res.body.message.type).to.equal('error')
      expect(ctx.res.body.message.text).to.be.a('string').and.not.empty
      sinon.assert.notCalled(ctx.next)
    })

    it('reads the config per request: turning OIDC off passes through', function (ctx) {
      const handler = ctx.Guard.passwordReset('submit')
      ctx.config = null
      handler({}, ctx.res, ctx.next)
      sinon.assert.calledOnceWithExactly(ctx.next)
      expect(ctx.res.body).to.equal(undefined)
    })
  })

  it('rejects an unknown kind', function (ctx) {
    expect(() => ctx.Guard.passwordReset('other')).to.throw()
  })
})
