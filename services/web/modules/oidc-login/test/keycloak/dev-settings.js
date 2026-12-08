// Settings override for a local, browser-usable dev instance (dev-up.sh).
// Loaded through OVERLEAF_CONFIG on top of config/settings.defaults.js.
// TEST ONLY: static secrets, OIDC pointing at the test Keycloak.
module.exports = {
  siteUrl: 'http://127.0.0.1:3000',
  // keeps /login/legacy for local admins (OIDC_ENABLE_LEGACY_LOGIN=true does
  // the same through the environment)
  enableLegacyLogin: true,
  allowPublicAccess: true,
  security: {
    sessionSecret: 'dev-only-session-secret',
    sessionSecretUpcoming: 'dev-only-session-secret-upcoming',
    sessionSecretFallback: 'dev-only-session-secret-fallback',
  },
  oidc: {
    enable: true,
    issuer: 'https://127.0.0.1:8443/realms/overleaf',
    clientId: 'overleaf',
    clientSecret: 'test-only-keycloak-client-secret',
    providerId: 'keycloak',
    providerName: 'Keycloak',
    requiredGroup: 'overleaf',
    passwordUrl: 'https://127.0.0.1:8443/realms/overleaf/account',
  },
}
