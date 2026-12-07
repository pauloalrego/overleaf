import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import sinon from 'sinon'
const modulePath = path.join(
  import.meta.dirname,
  '../../../app/src/OidcUserResolver.mjs'
)
const errorsPath = path.join(
  import.meta.dirname,
  '../../../app/src/OidcErrors.mjs'
)
const appErrorsPath = path.join(
  import.meta.dirname,
  '../../../../../app/src/Features/Errors/Errors.js'
)

const PROVIDER = 'oidc'
const OPTS = { providerId: PROVIDER, assumeEmailVerified: false }

describe('OidcUserResolver', function () {
  beforeEach(async function (ctx) {
    // Import after the module registry is reset so that error classes are the
    // same instances the resolver sees.
    const Errors = (await import(appErrorsPath)).default
    const oidcErrors = await import(errorsPath)
    const {
      OidcNoEmailError,
      OidcEmailUnverifiedError,
      OidcIdentityConflictError,
    } = oidcErrors
    ctx.OidcNoEmailError = OidcNoEmailError
    ctx.OidcEmailUnverifiedError = OidcEmailUnverifiedError
    ctx.OidcIdentityConflictError = OidcIdentityConflictError
    ctx.localUser = {
      _id: 'user-1',
      email: 'alice@lab.org',
      emails: [{ email: 'alice@lab.org', confirmedAt: new Date() }],
      thirdPartyIdentifiers: [],
    }
    ctx.createdUser = { _id: 'new-user', email: 'alice@lab.org' }

    ctx.ThirdPartyIdentityManager = {
      promises: {
        getUser: sinon.stub().rejects(new Errors.ThirdPartyUserNotFoundError()),
      },
    }
    ctx.UserGetter = {
      promises: { getUserByAnyEmail: sinon.stub().resolves(null) },
    }
    ctx.UserCreator = {
      promises: { createNewUser: sinon.stub().resolves(ctx.createdUser) },
    }
    ctx.Features = { hasFeature: sinon.stub().returns(false) }
    ctx.setRegistrationOpen = open => {
      ctx.Features.hasFeature.withArgs('registration').returns(open)
    }

    ctx.User = {
      updateOne: sinon.stub().returns({
        exec: sinon.stub().resolves({ modifiedCount: 1 }),
      }),
    }

    vi.doMock(
      '../../../../../app/src/Features/User/ThirdPartyIdentityManager.mjs',
      () => ({ default: ctx.ThirdPartyIdentityManager })
    )
    vi.doMock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({
      default: ctx.UserGetter,
    }))
    vi.doMock('../../../../../app/src/Features/User/UserCreator.mjs', () => ({
      default: ctx.UserCreator,
    }))
    vi.doMock('../../../../../app/src/infrastructure/Features.mjs', () => ({
      default: ctx.Features,
    }))
    vi.doMock('../../../../../app/src/models/User.mjs', () => ({
      User: ctx.User,
    }))

    ctx.resolveUser = (await import(modulePath)).resolveUser
  })

  describe('when the sub is already linked', function () {
    it('logs in without any e-mail lookup, update or creation', async function (ctx) {
      ctx.ThirdPartyIdentityManager.promises.getUser.resolves(ctx.localUser)
      const result = await ctx.resolveUser(
        { sub: 'abc', email: 'other@lab.org', email_verified: true },
        OPTS
      )
      expect(result).toEqual({ user: ctx.localUser, outcome: 'login' })
      expect(
        ctx.ThirdPartyIdentityManager.promises.getUser
      ).to.have.been.calledWith(PROVIDER, 'abc')
      expect(ctx.UserGetter.promises.getUserByAnyEmail.called).toBe(false)
      expect(ctx.User.updateOne.called).toBe(false)
      expect(ctx.UserCreator.promises.createNewUser.called).toBe(false)
    })

    it('propagates unexpected lookup errors', async function (ctx) {
      ctx.ThirdPartyIdentityManager.promises.getUser.rejects(new Error('db'))
      await expect(
        ctx.resolveUser({ sub: 'abc', email: 'a@b.org' }, OPTS)
      ).to.be.rejectedWith('db')
    })
  })

  describe('when a local account has the same e-mail', function () {
    it('links when email_verified is true and keeps the user', async function (ctx) {
      ctx.UserGetter.promises.getUserByAnyEmail.resolves(ctx.localUser)
      const result = await ctx.resolveUser(
        { sub: 'abc', email: 'alice@lab.org', email_verified: true },
        OPTS
      )
      expect(result).toEqual({ user: ctx.localUser, outcome: 'linked' })
      expect(ctx.User.updateOne.calledOnce).toBe(true)
      expect(ctx.User.updateOne.firstCall.args).toEqual([
        {
          _id: 'user-1',
          'thirdPartyIdentifiers.providerId': { $ne: PROVIDER },
        },
        {
          $push: {
            thirdPartyIdentifiers: {
              providerId: PROVIDER,
              externalUserId: 'abc',
              externalData: {},
            },
          },
        },
      ])
      expect(ctx.UserCreator.promises.createNewUser.called).toBe(false)
    })

    it('links when the claim is absent but assumeEmailVerified is set', async function (ctx) {
      ctx.UserGetter.promises.getUserByAnyEmail.resolves(ctx.localUser)
      const result = await ctx.resolveUser(
        { sub: 'abc', email: 'alice@lab.org' },
        { providerId: PROVIDER, assumeEmailVerified: true }
      )
      expect(result.outcome).toBe('linked')
      expect(ctx.User.updateOne.calledOnce).toBe(true)
    })

    it('rejects an unverified e-mail and never links', async function (ctx) {
      ctx.UserGetter.promises.getUserByAnyEmail.resolves(ctx.localUser)
      await expect(
        ctx.resolveUser(
          { sub: 'abc', email: 'alice@lab.org', email_verified: false },
          OPTS
        )
      ).to.be.rejectedWith(ctx.OidcEmailUnverifiedError)
      await expect(
        ctx.resolveUser({ sub: 'abc', email: 'alice@lab.org' }, OPTS)
      ).to.be.rejectedWith(ctx.OidcEmailUnverifiedError)
      expect(ctx.User.updateOne.called).toBe(false)
      expect(ctx.UserCreator.promises.createNewUser.called).toBe(false)
    })

    it('treats a non-boolean email_verified as unverified', async function (ctx) {
      ctx.UserGetter.promises.getUserByAnyEmail.resolves(ctx.localUser)
      await expect(
        ctx.resolveUser(
          { sub: 'abc', email: 'alice@lab.org', email_verified: 'true' },
          OPTS
        )
      ).to.be.rejectedWith(ctx.OidcEmailUnverifiedError)
    })

    it('refuses when the e-mail is linked to a different sub', async function (ctx) {
      ctx.UserGetter.promises.getUserByAnyEmail.resolves({
        ...ctx.localUser,
        thirdPartyIdentifiers: [
          { providerId: PROVIDER, externalUserId: 'other-sub' },
        ],
      })
      await expect(
        ctx.resolveUser(
          { sub: 'abc', email: 'alice@lab.org', email_verified: true },
          OPTS
        )
      ).to.be.rejectedWith(ctx.OidcIdentityConflictError)
      expect(ctx.User.updateOne.called).toBe(false)
    })

    it('ignores identities of other providers', async function (ctx) {
      ctx.UserGetter.promises.getUserByAnyEmail.resolves({
        ...ctx.localUser,
        thirdPartyIdentifiers: [
          { providerId: 'google', externalUserId: 'other-sub' },
        ],
      })
      const result = await ctx.resolveUser(
        { sub: 'abc', email: 'alice@lab.org', email_verified: true },
        OPTS
      )
      expect(result.outcome).toBe('linked')
    })

    it('maps a failed guarded update to a conflict', async function (ctx) {
      ctx.UserGetter.promises.getUserByAnyEmail.resolves(ctx.localUser)
      ctx.User.updateOne.returns({
        exec: sinon.stub().resolves({ modifiedCount: 0 }),
      })
      await expect(
        ctx.resolveUser(
          { sub: 'abc', email: 'alice@lab.org', email_verified: true },
          OPTS
        )
      ).to.be.rejectedWith(ctx.OidcIdentityConflictError)
    })

    it('maps a duplicate-key error on link to a conflict', async function (ctx) {
      ctx.UserGetter.promises.getUserByAnyEmail.resolves(ctx.localUser)
      ctx.User.updateOne.returns({
        exec: sinon
          .stub()
          .rejects(Object.assign(new Error('dup'), { code: 11000 })),
      })
      await expect(
        ctx.resolveUser(
          { sub: 'abc', email: 'alice@lab.org', email_verified: true },
          OPTS
        )
      ).to.be.rejectedWith(ctx.OidcIdentityConflictError)
    })

    it('refuses an unconfirmed primary e-mail entry when registration is open', async function (ctx) {
      ctx.setRegistrationOpen(true)
      ctx.UserGetter.promises.getUserByAnyEmail.resolves({
        ...ctx.localUser,
        emails: [{ email: 'alice@lab.org' }],
      })
      await expect(
        ctx.resolveUser(
          { sub: 'abc', email: 'alice@lab.org', email_verified: true },
          OPTS
        )
      ).to.be.rejectedWith(ctx.OidcEmailUnverifiedError)
      expect(ctx.User.updateOne.called).to.equal(false)
    })

    for (const open of [false, true]) {
      it(`refuses an unconfirmed secondary e-mail and never links (registration open: ${open})`, async function (ctx) {
        ctx.setRegistrationOpen(open)
        ctx.UserGetter.promises.getUserByAnyEmail.resolves({
          _id: 'attacker',
          email: 'attacker@evil.org',
          emails: [
            { email: 'attacker@evil.org', confirmedAt: new Date() },
            { email: 'alice@lab.org' },
          ],
          thirdPartyIdentifiers: [],
        })
        await expect(
          ctx.resolveUser(
            { sub: 'abc', email: 'alice@lab.org', email_verified: true },
            OPTS
          )
        ).to.be.rejectedWith(ctx.OidcEmailUnverifiedError)
        expect(ctx.User.updateOne.called).to.equal(false)
      })
    }

    it('links an unconfirmed primary e-mail when registration is closed', async function (ctx) {
      ctx.setRegistrationOpen(false)
      ctx.UserGetter.promises.getUserByAnyEmail.resolves({
        ...ctx.localUser,
        emails: [{ email: 'alice@lab.org' }],
      })
      const result = await ctx.resolveUser(
        { sub: 'abc', email: 'alice@lab.org', email_verified: true },
        OPTS
      )
      expect(result.outcome).to.equal('linked')
      expect(ctx.User.updateOne.calledOnce).to.equal(true)
    })

    it('still requires a verified claim for an unconfirmed primary when registration is closed', async function (ctx) {
      ctx.setRegistrationOpen(false)
      ctx.UserGetter.promises.getUserByAnyEmail.resolves({
        ...ctx.localUser,
        emails: [{ email: 'alice@lab.org' }],
      })
      await expect(
        ctx.resolveUser({ sub: 'abc', email: 'alice@lab.org' }, OPTS)
      ).to.be.rejectedWith(ctx.OidcEmailUnverifiedError)
      expect(ctx.User.updateOne.called).to.equal(false)
    })

    it('links a confirmed primary e-mail when registration is open', async function (ctx) {
      ctx.setRegistrationOpen(true)
      ctx.UserGetter.promises.getUserByAnyEmail.resolves(ctx.localUser)
      const result = await ctx.resolveUser(
        { sub: 'abc', email: 'alice@lab.org', email_verified: true },
        OPTS
      )
      expect(result.outcome).to.equal('linked')
    })

    it('refuses a primary e-mail without an emails entry when registration is open', async function (ctx) {
      ctx.setRegistrationOpen(true)
      ctx.UserGetter.promises.getUserByAnyEmail.resolves({
        ...ctx.localUser,
        emails: undefined,
      })
      await expect(
        ctx.resolveUser(
          { sub: 'abc', email: 'alice@lab.org', email_verified: true },
          OPTS
        )
      ).to.be.rejectedWith(ctx.OidcEmailUnverifiedError)
      expect(ctx.User.updateOne.called).to.equal(false)
    })

    it('links a confirmed secondary e-mail entry', async function (ctx) {
      ctx.UserGetter.promises.getUserByAnyEmail.resolves({
        _id: 'user-2',
        email: 'main@lab.org',
        emails: [
          { email: 'main@lab.org', confirmedAt: new Date() },
          { email: 'alice@lab.org', confirmedAt: new Date() },
        ],
        thirdPartyIdentifiers: [],
      })
      const result = await ctx.resolveUser(
        { sub: 'abc', email: 'alice@lab.org', email_verified: true },
        OPTS
      )
      expect(result.outcome).to.equal('linked')
    })

    it('trims and lowercases the e-mail before lookup', async function (ctx) {
      ctx.UserGetter.promises.getUserByAnyEmail.resolves(ctx.localUser)
      const result = await ctx.resolveUser(
        { sub: 'abc', email: ' Alice@Lab.org ', email_verified: true },
        OPTS
      )
      expect(ctx.UserGetter.promises.getUserByAnyEmail).to.have.been.calledWith(
        'alice@lab.org'
      )
      expect(result.outcome).toBe('linked')
    })
  })

  describe('when there is no collision', function () {
    it('creates a confirmed user with no password', async function (ctx) {
      const before = Date.now()
      const result = await ctx.resolveUser(
        {
          sub: 'abc',
          email: 'Alice@Lab.org ',
          email_verified: true,
          given_name: 'Alice',
          family_name: 'Smith',
          name: 'Alice Smith',
        },
        OPTS
      )
      expect(result).toEqual({ user: ctx.createdUser, outcome: 'created' })
      const [attrs, options] =
        ctx.UserCreator.promises.createNewUser.firstCall.args
      expect(attrs.email).toBe('alice@lab.org')
      expect(attrs.first_name).toBe('Alice')
      expect(attrs.last_name).toBe('Smith')
      expect(attrs.analyticsId).toMatch(/^[0-9a-f-]{36}$/)
      expect(attrs).not.toHaveProperty('hashedPassword')
      expect(attrs).not.toHaveProperty('password')
      expect(attrs.thirdPartyIdentifiers).toEqual([
        { providerId: PROVIDER, externalUserId: 'abc', externalData: {} },
      ])
      expect(options.confirmedAt).toBeInstanceOf(Date)
      expect(options.confirmedAt.getTime()).toBeGreaterThanOrEqual(before)
    })

    it('creates without confirmedAt when the e-mail is not verified', async function (ctx) {
      for (const claims of [
        { sub: 'abc', email: 'a@lab.org' },
        { sub: 'abc', email: 'a@lab.org', email_verified: false },
      ]) {
        ctx.UserCreator.promises.createNewUser.resetHistory()
        const result = await ctx.resolveUser(claims, OPTS)
        expect(result.outcome).toBe('created')
        const [, options] =
          ctx.UserCreator.promises.createNewUser.firstCall.args
        expect(options).not.toHaveProperty('confirmedAt')
      }
    })

    it('creates with confirmedAt when assumeEmailVerified is set', async function (ctx) {
      await ctx.resolveUser(
        { sub: 'abc', email: 'a@lab.org' },
        { providerId: PROVIDER, assumeEmailVerified: true }
      )
      const [, options] = ctx.UserCreator.promises.createNewUser.firstCall.args
      expect(options.confirmedAt).toBeInstanceOf(Date)
    })

    it('falls back to name for first_name', async function (ctx) {
      await ctx.resolveUser(
        { sub: 'abc', email: 'a@lab.org', name: 'Alice Smith' },
        OPTS
      )
      const [attrs] = ctx.UserCreator.promises.createNewUser.firstCall.args
      expect(attrs.first_name).toBe('Alice Smith')
    })

    it('still creates the user without given_name or name', async function (ctx) {
      const result = await ctx.resolveUser(
        { sub: 'abc', email: 'a@lab.org' },
        OPTS
      )
      expect(result.outcome).toBe('created')
      const [attrs] = ctx.UserCreator.promises.createNewUser.firstCall.args
      expect(attrs.first_name).toBeUndefined()
      expect(attrs.last_name).toBe('')
    })

    it('maps a duplicate-key error on create to a conflict', async function (ctx) {
      ctx.UserCreator.promises.createNewUser.rejects(
        Object.assign(new Error('dup'), { code: 11000 })
      )
      await expect(
        ctx.resolveUser({ sub: 'abc', email: 'a@lab.org' }, OPTS)
      ).to.be.rejectedWith(ctx.OidcIdentityConflictError)
    })

    it('propagates other creation errors', async function (ctx) {
      ctx.UserCreator.promises.createNewUser.rejects(new Error('boom'))
      await expect(
        ctx.resolveUser({ sub: 'abc', email: 'a@lab.org' }, OPTS)
      ).to.be.rejectedWith('boom')
    })
  })

  describe('when there is no e-mail claim', function () {
    it('rejects with OidcNoEmailError for missing or blank e-mail', async function (ctx) {
      await expect(ctx.resolveUser({ sub: 'abc' }, OPTS)).to.be.rejectedWith(
        ctx.OidcNoEmailError
      )
      await expect(
        ctx.resolveUser({ sub: 'abc', email: '   ' }, OPTS)
      ).to.be.rejectedWith(ctx.OidcNoEmailError)
      expect(ctx.UserCreator.promises.createNewUser.called).toBe(false)
    })
  })
})
