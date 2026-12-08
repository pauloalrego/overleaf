#!/usr/bin/env node
// TEST ONLY: end-to-end checks of a deployment started by keycloak-test.sh.
// Dependency free (Node >= 18). Talks to Overleaf and Keycloak like a browser
// (separate cookie jars, manual redirects) and maps keycloak.test to
// 127.0.0.1 itself, so /etc/hosts does not need to be edited.
//
//   node deploy/test/smoke-test.mjs plain   # stack without OIDC
//   node deploy/test/smoke-test.mjs oidc    # stack with the Keycloak override
//
// Environment: SITE_URL (default http://127.0.0.1:8080), KEYCLOAK_CERT_DIR
// (CA for https://keycloak.test:8443, as created by keycloak-test.sh),
// ADMIN_EMAIL / ADMIN_PASSWORD (local admin, test values by default).
import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const SITE_URL = process.env.SITE_URL || 'http://127.0.0.1:8080'
const ISSUER = 'https://keycloak.test:8443/realms/overleaf'
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@example.com'
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-only-Pw-9f3k27xq'
const KC_PASSWORDS = { alice: 'test-only-alice-pw', bob: 'test-only-bob-pw' }
const certDir =
  process.env.KEYCLOAK_CERT_DIR ||
  path.join(process.env.TMPDIR || os.tmpdir(), 'overleaf-deploy-test-certs')

const lookup = (hostname, options, callback) => {
  if (hostname === 'keycloak.test') {
    return options.all
      ? callback(null, [{ address: '127.0.0.1', family: 4 }])
      : callback(null, '127.0.0.1', 4)
  }
  return dns.lookup(hostname, options, callback)
}

/** Minimal cookie jar: one name->value map per host (enough for this test). */
class Browser {
  constructor() {
    this.cookies = new Map()
  }

  cookieHeader(url) {
    const jar = this.cookies.get(url.host)
    if (!jar) return undefined
    return [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  store(url, setCookie = []) {
    const jar = this.cookies.get(url.host) || new Map()
    for (const line of setCookie) {
      const [pair] = line.split(';')
      const i = pair.indexOf('=')
      jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim())
    }
    this.cookies.set(url.host, jar)
  }

  request(target, { method = 'GET', headers = {}, body } = {}) {
    const url = new URL(target, SITE_URL)
    const mod = url.protocol === 'https:' ? https : http
    const cookie = this.cookieHeader(url)
    const opts = {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...headers },
      lookup,
    }
    if (url.protocol === 'https:') {
      opts.ca = fs.readFileSync(path.join(certDir, 'cert.pem'))
    }
    return new Promise((resolve, reject) => {
      const req = mod.request(url, opts, res => {
        const chunks = []
        res.on('data', c => chunks.push(c))
        res.on('end', () => {
          this.store(url, res.headers['set-cookie'])
          resolve({
            status: res.statusCode,
            location: res.headers.location
              ? new URL(res.headers.location, url).toString()
              : undefined,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          })
        })
      })
      req.on('error', reject)
      if (body) req.write(body)
      req.end()
    })
  }
}

let failures = 0
function check(name, condition, detail = '') {
  console.log(
    `${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`
  )
  if (!condition) failures++
}

const csrfOf = html =>
  (html.match(/name="ol-csrfToken" content="([^"]+)"/) || [])[1]
const decode = s =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&#x3D;/g, '=')
    .replace(/&quot;/g, '"')

async function passwordLogin(path_) {
  const b = new Browser()
  const page = await b.request(path_)
  const csrf = csrfOf(page.text)
  const res = await b.request(path_, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      _csrf: csrf,
    }),
  })
  const project = await b.request('/project')
  return { page, res, project }
}

async function oidcLogin(username) {
  const b = new Browser()
  const start = await b.request('/auth/oidc')
  if (start.status !== 302 || !start.location?.startsWith(ISSUER)) {
    return { start }
  }
  const form = await b.request(start.location)
  const action = (form.text.match(/id="kc-form-login"[^>]*action="([^"]+)"/) ||
    form.text.match(/action="([^"]+)"[^>]*id="kc-form-login"/) ||
    [])[1]
  if (!action) return { start, form }
  const submit = await b.request(decode(action), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      username,
      password: KC_PASSWORDS[username],
      credentialId: '',
    }).toString(),
  })
  const callback = submit.location
    ? await b.request(submit.location)
    : undefined
  const project = await b.request('/project')
  return { start, form, submit, callback, project }
}

async function plainChecks() {
  const status = await new Browser().request('/status')
  check('GET /status is 200', status.status === 200, status.text.trim())
  const login = await new Browser().request('/login')
  check(
    'GET /login renders the password form',
    login.status === 200 && /type="password"/.test(login.text)
  )
  const legacy = await passwordLogin('/login/legacy')
  check(
    'admin logs in at /login/legacy (OIDC_ENABLE_LEGACY_LOGIN=true)',
    legacy.res.status === 200 && legacy.project.status === 200,
    `POST ${legacy.res.status}, /project ${legacy.project.status}`
  )
  const normal = await passwordLogin('/login')
  check(
    'admin logs in at /login (OIDC off)',
    normal.res.status === 200 && normal.project.status === 200,
    `POST ${normal.res.status}, /project ${normal.project.status}`
  )
}

async function oidcChecks() {
  const login = await new Browser().request('/login')
  check(
    'GET /login shows the SSO button',
    login.status === 200 &&
      /Keycloak/.test(login.text) &&
      /\/auth\/oidc/.test(login.text)
  )

  const alice = await oidcLogin('alice')
  check(
    'alice: /auth/oidc redirects to the issuer',
    alice.start.status === 302,
    alice.start.location
  )
  check('alice: Keycloak login form', alice.form?.status === 200)
  check(
    'alice: Keycloak redirects to the callback',
    alice.submit?.location?.startsWith(`${SITE_URL}/auth/oidc/callback`),
    alice.submit?.location?.split('?')[0]
  )
  check(
    'alice: callback redirects to /project',
    alice.callback?.status === 302 &&
      new URL(alice.callback.location).pathname === '/project',
    `${alice.callback?.status} ${alice.callback?.location}`
  )
  check('alice: /project is 200 (logged in)', alice.project?.status === 200)

  const bob = await oidcLogin('bob')
  check(
    'bob (not in group): callback is 403',
    bob.callback?.status === 403,
    String(bob.callback?.status)
  )
  check(
    'bob: not logged in afterwards',
    bob.project?.status === 302,
    `/project ${bob.project?.status}`
  )

  const legacy = await passwordLogin('/login/legacy')
  check(
    'admin logs in at /login/legacy with OIDC on',
    legacy.res.status === 200 && legacy.project.status === 200,
    `POST ${legacy.res.status}, /project ${legacy.project.status}`
  )
  const refused = await passwordLogin('/login')
  check(
    'POST /login is refused with OIDC on',
    refused.res.status === 403,
    `POST ${refused.res.status}`
  )

  const reset = await new Browser().request('/user/password/reset')
  check(
    'password reset redirects to OIDC_PASSWORD_URL',
    reset.status === 302 && reset.location === `${ISSUER}/account`,
    `${reset.status} ${reset.location}`
  )
}

const mode = process.argv[2] || 'oidc'
await (mode === 'plain' ? plainChecks() : oidcChecks())
console.log(failures ? `${failures} check(s) failed` : 'all checks passed')
process.exit(failures ? 1 : 0)
