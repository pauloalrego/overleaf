const base = require(process.env.BASE_CONFIG)

// OIDC against the real Keycloak started by run-keycloak.sh. Test only.
module.exports = base.mergeWith({
  enableLegacyLogin: true,
  allowPublicAccess: true,
  siteUrl: 'http://127.0.0.1:23000',
  recaptcha: {
    endpoint: 'http://127.0.0.1:2222/recaptcha/api/siteverify',
  },
  oidc: {
    enable: true,
    issuer:
      process.env.KEYCLOAK_ISSUER || 'https://127.0.0.1:8443/realms/overleaf',
    clientId: 'overleaf',
    clientSecret: 'test-only-keycloak-client-secret',
    providerId: 'keycloak',
    providerName: 'Keycloak',
    requiredGroup: 'overleaf',
    passwordUrl: 'https://127.0.0.1:8443/realms/overleaf/account',
  },
  test: {
    counterInit: 240000,
  },
})
