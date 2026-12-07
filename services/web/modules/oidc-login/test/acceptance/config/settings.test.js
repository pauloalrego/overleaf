const base = require(process.env.BASE_CONFIG)

// OIDC is switched on for this module's acceptance run only: routes are
// registered once at app start, so the settings have to be in place before
// the app boots. The fake identity provider (src/FakeOidcProvider.mjs)
// listens on the issuer port below.
module.exports = base.mergeWith({
  enableLegacyLogin: true,
  // the acceptance helpers fetch /dev/csrf before logging in
  allowPublicAccess: true,
  // MockReCaptchaApi (started by InitApp) answers 'valid' captcha responses
  recaptcha: {
    endpoint: 'http://127.0.0.1:2222/recaptcha/api/siteverify',
  },
  oidc: {
    enable: true,
    issuer: 'https://127.0.0.1:23999',
    clientId: 'overleaf-test',
    clientSecret: 'overleaf-test-secret',
    providerId: 'fake-idp',
    providerName: 'Fake IdP',
    scopes: 'openid profile email groups',
    groupsClaim: 'groups',
    requiredGroup: 'overleaf',
    passwordUrl: 'https://idp.example.com/if/user/#/settings',
    assumeEmailVerified: false,
  },
  test: {
    counterInit: 230000,
  },
})
