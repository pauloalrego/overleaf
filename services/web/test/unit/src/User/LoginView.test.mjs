import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import pug from 'pug'

const viewPath = path.resolve(
  import.meta.dirname,
  '../../../../app/views/user/login.pug'
)
const STUB_LAYOUT = 'stub-layout.pug'
// minimal stand-in for the real layout: provides the blocks and mixins that
// login.pug relies on, without pulling in the whole site layout
const stubLayoutSource = [
  'mixin formMessagesNewStyle',
  '\tdiv.form-messages',
  'mixin customFormMessageNewStyle(key, kind)',
  '\tblock',
  'block vars',
  'block content',
].join('\n')

function renderLogin(locals) {
  const source = fs
    .readFileSync(viewPath, 'utf8')
    .replace('extends ../layout-website-redesign', `extends ${STUB_LAYOUT}`)
  const render = pug.compile(source, {
    filename: viewPath,
    plugins: [
      {
        resolve: filename =>
          filename.endsWith(STUB_LAYOUT) ? STUB_LAYOUT : undefined,
        read: filename =>
          filename === STUB_LAYOUT ? stubLayoutSource : undefined,
      },
    ],
  })
  return render({
    translate: (key, vars) =>
      vars ? `${key}:${Object.values(vars).join(',')}` : key,
    csrfToken: 'csrf-token',
    ...locals,
  })
}

describe('user/login.pug', function () {
  it('posts to /login when oidc is off', function () {
    const html = renderLogin({
      oidc: { enabled: false, providerName: '', legacy: false },
    })
    expect(html).to.match(/<form[^>]*action="\/login"/)
    expect(html).to.include('type="password"')
    expect(html).to.not.include('/auth/oidc')
  })

  it('shows only the provider button on /login when oidc is on', function () {
    const html = renderLogin({
      oidc: { enabled: true, providerName: 'Authentik', legacy: false },
    })
    expect(html).to.not.include('<form')
    expect(html).to.not.include('type="password"')
    expect(html).to.not.include('/user/password/reset')
    expect(html).to.match(
      /<a[^>]*href="\/auth\/oidc"[^>]*>sign_in_with_provider:Authentik<\/a>/
    )
  })

  it('posts the legacy form to /login/legacy when oidc is on', function () {
    const html = renderLogin({
      oidc: { enabled: true, providerName: 'Authentik', legacy: true },
    })
    expect(html).to.match(/<form[^>]*action="\/login\/legacy"/)
    expect(html).to.match(/<input[^>]*name="_csrf"[^>]*value="csrf-token"/)
    expect(html).to.include('type="password"')
    expect(html).to.not.include('/auth/oidc')
  })
})
