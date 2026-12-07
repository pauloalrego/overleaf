import '../../../../../test/acceptance/src/helpers/InitApp.mjs'
import { expect } from 'chai'
import cheerio from 'cheerio'
import fetch from 'node-fetch'
import { CookieJar } from 'tough-cookie'
import Settings from '@overleaf/settings'
import UserHelper from '../../../../../test/acceptance/src/helpers/UserHelper.mjs'

// Integration test against a real Keycloak (see README, "Testing against
// Keycloak locally"). Skipped unless KEYCLOAK_ISSUER is set, and kept out of
// the default acceptance directory so the normal suite never needs Keycloak.
const describeIfKeycloak = process.env.KEYCLOAK_ISSUER
  ? describe
  : describe.skip

const PASSWORDS = {
  alice: 'test-only-alice-pw',
  bob: 'test-only-bob-pw',
  carol: 'test-only-carol-pw',
}

/**
 * Drives the login as a browser would: Overleaf /auth/oidc -> Keycloak login
 * form -> Keycloak redirect to the Overleaf callback.
 */
async function loginViaKeycloak(username) {
  const browser = new UserHelper()
  const start = await browser.fetch('/auth/oidc')
  expect(start.status).to.equal(302)
  const authUrl = start.headers.get('location')
  expect(authUrl.startsWith(Settings.oidc.issuer)).to.equal(true)

  const jar = new CookieJar()
  const kcFetch = async (url, opts = {}) => {
    const cookie = jar.getCookieStringSync(url)
    const response = await fetch(url, {
      redirect: 'manual',
      ...opts,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...opts.headers },
    })
    for (const c of response.headers.raw()['set-cookie'] || []) {
      jar.setCookieSync(c, url)
    }
    return response
  }

  const loginPage = await kcFetch(authUrl)
  expect(loginPage.status).to.equal(200)
  const $ = cheerio.load(await loginPage.text())
  const action = $('form#kc-form-login').attr('action')
  expect(action, 'Keycloak login form').to.exist

  const submit = await kcFetch(action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      username,
      password: PASSWORDS[username],
      credentialId: '',
    }),
  })
  expect(submit.status).to.equal(302)
  const callbackUrl = new URL(submit.headers.get('location'))
  expect(callbackUrl.origin + callbackUrl.pathname).to.equal(
    `${Settings.siteUrl}/auth/oidc/callback`
  )
  const callback = await browser.fetch(
    callbackUrl.pathname + callbackUrl.search
  )
  return { browser, callback }
}

function pathOf(response) {
  return new URL(response.headers.get('location'), 'http://placeholder')
    .pathname
}

describeIfKeycloak('OIDC login against real Keycloak', function () {
  this.timeout(60000)
  let previousTls
  let savedOidc

  before(function () {
    previousTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    // Keycloak runs with a self-signed certificate; process-wide, restored
    // in after()
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  })

  after(function () {
    if (previousTls === undefined) {
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    } else {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTls
    }
  })

  beforeEach(function () {
    savedOidc = Settings.oidc
  })

  afterEach(function () {
    Settings.oidc = savedOidc
  })

  it('advertises the configured issuer in discovery', async function () {
    const response = await fetch(
      `${Settings.oidc.issuer}/.well-known/openid-configuration`
    )
    const metadata = await response.json()
    expect(metadata.issuer).to.equal(Settings.oidc.issuer)
  })

  for (const requiredGroup of ['overleaf', '/overleaf']) {
    describe(`OIDC_REQUIRED_GROUP=${requiredGroup}`, function () {
      beforeEach(function () {
        Settings.oidc = { ...Settings.oidc, requiredGroup }
      })

      it('logs in alice (member, verified email) and creates her user', async function () {
        const { browser, callback } = await loginViaKeycloak('alice')
        expect(callback.status).to.equal(302)
        expect(pathOf(callback)).to.equal('/project')
        expect(await browser.isLoggedIn()).to.equal(true)
        expect((await browser.fetch('/project')).status).to.equal(200)

        const alice = await UserHelper.getUser({ email: 'alice@example.com' })
        expect(alice.user.first_name).to.equal('Alice')
        expect(alice.user.last_name).to.equal('Member')
        expect(alice.user.thirdPartyIdentifiers).to.have.length(1)
        expect(alice.user.thirdPartyIdentifiers[0].providerId).to.equal(
          'keycloak'
        )
        expect(alice.user.emails[0].confirmedAt).to.exist
        expect(alice.user.hashedPassword).to.not.exist
      })

      it('refuses bob (not in the group) and creates nothing', async function () {
        const { browser, callback } = await loginViaKeycloak('bob')
        expect(callback.status).to.equal(403)
        expect(await browser.isLoggedIn()).to.equal(false)
        await expectNoUser('bob@example.com')
      })
    })
  }

  it('logs the same alice in again without creating a second user', async function () {
    await loginViaKeycloak('alice')
    const { browser, callback } = await loginViaKeycloak('alice')
    expect(pathOf(callback)).to.equal('/project')
    expect(await browser.isLoggedIn()).to.equal(true)
  })

  it('links an existing local alice and keeps her account', async function () {
    const local = await UserHelper.createUser({ email: 'alice@example.com' })
    const { callback } = await loginViaKeycloak('alice')
    expect(pathOf(callback)).to.equal('/project')
    const linked = await UserHelper.getUser({ _id: local.user._id })
    expect(linked.user.thirdPartyIdentifiers).to.have.length(1)
  })

  it('creates carol (member, email_verified false) without confirming her email', async function () {
    const { browser, callback } = await loginViaKeycloak('carol')
    expect(callback.status).to.equal(302)
    expect(await browser.isLoggedIn()).to.equal(true)
    const carol = await UserHelper.getUser({ email: 'carol@example.com' })
    expect(carol.user.emails[0].confirmedAt).to.not.exist
  })

  it('refuses to link an existing local carol on an unverified email', async function () {
    const local = await UserHelper.createUser({ email: 'carol@example.com' })
    const { browser, callback } = await loginViaKeycloak('carol')
    expect(callback.status).to.equal(403)
    expect(await browser.isLoggedIn()).to.equal(false)
    const untouched = await UserHelper.getUser({ _id: local.user._id })
    expect(untouched.user.thirdPartyIdentifiers || []).to.have.length(0)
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
