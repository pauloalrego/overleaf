import '../../../../../test/acceptance/src/helpers/InitApp.mjs'
import crypto from 'node:crypto'
import { expect } from 'chai'
import Settings from '@overleaf/settings'
import Features from '../../../../../app/src/infrastructure/Features.mjs'
import UserHelper from '../../../../../test/acceptance/src/helpers/UserHelper.mjs'
import { Project } from '../../../../../app/src/models/Project.mjs'
import FakeOidcProvider from './FakeOidcProvider.mjs'

const CLIENT_ID = 'overleaf-test'
const CLIENT_SECRET = 'overleaf-test-secret'
const PROVIDER_ID = 'fake-idp'
const PASSWORD_URL = 'https://idp.example.com/if/user/#/settings'

describe('OIDC login', function () {
  let provider
  let previousTlsSetting

  before('start the fake identity provider', async function () {
    // openid-client only talks to https issuers; the fake provider uses a
    // self-signed certificate that this test process has to accept. This is
    // process-wide (every outgoing https request of the mocha process) for
    // the whole suite and is restored in the after() hook below.
    previousTlsSetting = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    provider = new FakeOidcProvider({
      port: 23999,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    })
    await provider.start()
    expect(Settings.oidc.issuer).to.equal(provider.issuer)
  })

  after('stop the fake identity provider', async function () {
    await provider.stop()
    if (previousTlsSetting === undefined) {
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    } else {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTlsSetting
    }
  })

  // finishLogin answers with an absolute URL built from the site URL
  function redirectPath(response) {
    return new URL(response.headers.get('location'), 'http://placeholder')
      .pathname
  }

  function randomEmail(label) {
    return `${label}.${crypto.randomUUID()}@example.com`
  }

  function claimsFor(email, overrides = {}) {
    return {
      sub: crypto.randomUUID(),
      email,
      email_verified: true,
      given_name: 'Ada',
      family_name: 'Lovelace',
      groups: ['overleaf'],
      ...overrides,
    }
  }

  /**
   * Drives the whole authorization-code flow as a browser would: start at
   * /auth/oidc, read the redirect to the provider, let the provider issue a
   * code for the given claims and hit the callback with it.
   */
  async function loginThroughProvider(claims, { state, forgeSignature } = {}) {
    const browser = new UserHelper()
    const start = await browser.fetch('/auth/oidc')
    expect(start.status).to.equal(302)
    const authorizationUrl = new URL(start.headers.get('location'))
    expect(authorizationUrl.origin).to.equal(provider.issuer)
    expect(authorizationUrl.searchParams.get('code_challenge_method')).to.equal(
      'S256'
    )

    const code = provider.issueCode(authorizationUrl, claims, {
      forgeSignature,
    })
    const query = new URLSearchParams({
      code,
      state: state || authorizationUrl.searchParams.get('state'),
    })
    const callback = await browser.fetch(`/auth/oidc/callback?${query}`)
    return { browser, callback }
  }

  async function postPasswordLogin(path, email, password) {
    const browser = new UserHelper()
    await browser.getCsrfToken()
    const response = await browser.fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        'g-recaptcha-response': 'valid',
        email,
        password,
      }),
    })
    return { browser, response }
  }

  describe('sign in through the provider', function () {
    it('logs in a member of the required group and lands on /project', async function () {
      const email = randomEmail('member')
      const { browser, callback } = await loginThroughProvider(claimsFor(email))
      expect(callback.status).to.equal(302)
      expect(redirectPath(callback)).to.equal('/project')
      expect(await browser.isLoggedIn()).to.equal(true)

      const project = await browser.fetch('/project')
      expect(project.status).to.equal(200)

      const created = await UserHelper.getUser({ email })
      expect(created.user.thirdPartyIdentifiers).to.have.length(1)
      expect(created.user.thirdPartyIdentifiers[0].providerId).to.equal(
        PROVIDER_ID
      )
      expect(created.user.hashedPassword).to.not.exist
      expect(created.user.emails[0].confirmedAt).to.exist
    })

    it('refuses a user outside the required group and creates no session', async function () {
      const email = randomEmail('outsider')
      const { browser, callback } = await loginThroughProvider(
        claimsFor(email, { groups: ['other-team'] })
      )
      expect(callback.status).to.equal(403)
      expect(await browser.isLoggedIn()).to.equal(false)
      await expectNoUser(email)
    })

    it('refuses an ID token signed with a key that is not in the JWKS', async function () {
      const email = randomEmail('forged-token')
      const { browser, callback } = await loginThroughProvider(
        claimsFor(email),
        { forgeSignature: true }
      )
      expect(callback.status).to.equal(400)
      expect(await browser.isLoggedIn()).to.equal(false)
      await expectNoUser(email)
    })

    it('refuses a callback whose state does not match', async function () {
      const email = randomEmail('forged')
      const { browser, callback } = await loginThroughProvider(
        claimsFor(email),
        { state: 'not-the-state-overleaf-issued' }
      )
      expect(callback.status).to.equal(400)
      expect(await browser.isLoggedIn()).to.equal(false)
      await expectNoUser(email)
    })
  })

  describe('existing local accounts', function () {
    it('links a verified email and keeps the projects', async function () {
      // registration is closed in CE, so the unconfirmed primary email of an
      // admin-created account is trusted for linking (not so on SaaS)
      if (Features.hasFeature('registration')) {
        this.skip()
      }
      const local = await UserHelper.createUser({ email: randomEmail('local') })
      // a bare project document is enough: the history service that
      // createBlankProject needs is not part of this acceptance setup
      const project = await new Project({
        name: 'kept-project',
        owner_ref: local.user._id,
      }).save()

      const { browser, callback } = await loginThroughProvider(
        claimsFor(local.user.email)
      )
      expect(callback.status).to.equal(302)
      expect(redirectPath(callback)).to.equal('/project')
      expect(await browser.isLoggedIn()).to.equal(true)

      const linked = await UserHelper.getUser({ _id: local.user._id })
      expect(linked.user.thirdPartyIdentifiers).to.have.length(1)
      expect(linked.user.thirdPartyIdentifiers[0].providerId).to.equal(
        PROVIDER_ID
      )
      const owned = await Project.find({ owner_ref: local.user._id }).exec()
      expect(owned.map(p => p._id.toString())).to.deep.equal([
        project._id.toString(),
      ])
    })

    it('refuses to link when the provider does not vouch for the email', async function () {
      const local = await UserHelper.createUser({ email: randomEmail('local') })
      const { browser, callback } = await loginThroughProvider(
        claimsFor(local.user.email, { email_verified: false })
      )
      expect(callback.status).to.equal(403)
      expect(await browser.isLoggedIn()).to.equal(false)

      const untouched = await UserHelper.getUser({ _id: local.user._id })
      expect(untouched.user.thirdPartyIdentifiers || []).to.have.length(0)
    })
  })

  describe('password routes while OIDC is on', function () {
    let admin
    let regular

    // the database is purged after every test, so create the users per test
    beforeEach(async function () {
      admin = await UserHelper.createUser({
        email: randomEmail('admin'),
        isAdmin: true,
      })
      regular = await UserHelper.createUser({ email: randomEmail('regular') })
    })

    it('refuses POST /login even with a valid local password', async function () {
      const { browser, response } = await postPasswordLogin(
        '/login',
        regular.user.email,
        regular.getDefaultPassword()
      )
      expect(response.status).to.equal(403)
      expect(await browser.isLoggedIn()).to.equal(false)
    })

    it('accepts POST /login/legacy for a local admin', async function () {
      const { browser, response } = await postPasswordLogin(
        '/login/legacy',
        admin.user.email,
        admin.getDefaultPassword()
      )
      expect(response.status).to.equal(200)
      expect((await response.json()).redir).to.equal('/project')
      expect(await browser.isLoggedIn()).to.equal(true)
    })

    it('refuses POST /login/legacy for a non-admin', async function () {
      const { browser, response } = await postPasswordLogin(
        '/login/legacy',
        regular.user.email,
        regular.getDefaultPassword()
      )
      expect(response.status).to.equal(403)
      expect(await browser.isLoggedIn()).to.equal(false)
    })

    it('redirects the password reset page to the provider', async function () {
      const browser = new UserHelper()
      const response = await browser.fetch('/user/password/reset')
      expect(response.status).to.equal(302)
      expect(response.headers.get('location')).to.equal(PASSWORD_URL)
    })

    it('refuses to submit a password reset request', async function () {
      const browser = new UserHelper()
      await browser.getCsrfToken()
      const response = await browser.fetch('/user/password/reset', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ email: regular.user.email }),
      })
      expect(response.status).to.equal(403)
    })
  })

  describe('with OIDC not configured', function () {
    let savedOidc

    // The routes were registered at app start, but every guard reads the
    // settings per request, so switching `enable` off behaves like a
    // deployment without OIDC for the password routes.
    beforeEach(function () {
      savedOidc = Settings.oidc
      Settings.oidc = { ...Settings.oidc, enable: false }
    })

    afterEach(function () {
      Settings.oidc = savedOidc
    })

    it('still logs in with a password on POST /login', async function () {
      const local = await UserHelper.createUser({ email: randomEmail('plain') })
      const { browser, response } = await postPasswordLogin(
        '/login',
        local.user.email,
        local.getDefaultPassword()
      )
      expect(response.status).to.equal(200)
      expect((await response.json()).redir).to.equal('/project')
      expect(await browser.isLoggedIn()).to.equal(true)
    })

    it('does not redirect the password reset page', async function () {
      const browser = new UserHelper()
      const response = await browser.fetch('/user/password/reset')
      // the normal reset form is rendered, not a redirect to the provider
      expect(response.status).to.equal(200)
      expect(response.headers.get('location')).to.not.exist
    })
  })

  async function expectNoUser(email) {
    let found = true
    try {
      await UserHelper.getUser({ email })
    } catch {
      found = false
    }
    expect(found, `no user should exist for ${email}`).to.equal(false)
  }
})
