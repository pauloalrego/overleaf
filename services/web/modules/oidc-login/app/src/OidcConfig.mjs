import Settings from '@overleaf/settings'

/**
 * @typedef {object} OidcSettings
 * @property {boolean} enable
 * @property {string} issuer
 * @property {string} clientId
 * @property {string} clientSecret
 * @property {string} providerId
 * @property {string} providerName
 * @property {string} scopes
 * @property {string} groupsClaim
 * @property {string} [requiredGroup]
 * @property {string} [passwordUrl]
 * @property {boolean} assumeEmailVerified
 */

/**
 * Returns the OIDC configuration with defaults applied, or null when OIDC
 * login is not enabled.
 *
 * @param {{ oidc?: Partial<OidcSettings> }} [settings]
 * @returns {OidcSettings | null}
 */
function getConfig(settings = Settings) {
  const oidc = settings.oidc
  if (!oidc || !oidc.enable) {
    return null
  }
  return {
    enable: true,
    issuer: oidc.issuer,
    clientId: oidc.clientId,
    clientSecret: oidc.clientSecret,
    providerId: oidc.providerId || 'oidc',
    providerName: oidc.providerName || 'SSO',
    scopes: oidc.scopes || 'openid profile email',
    groupsClaim: oidc.groupsClaim || 'groups',
    requiredGroup: oidc.requiredGroup,
    passwordUrl: oidc.passwordUrl,
    assumeEmailVerified: Boolean(oidc.assumeEmailVerified),
  }
}

/**
 * Warn that any user of the identity provider can sign in when no required
 * group is configured.
 *
 * @param {OidcSettings} config
 * @param {{ warn: (...args: any[]) => void }} logger
 */
function warnIfNoGroup(config, logger) {
  if (!config.requiredGroup) {
    logger.warn(
      {},
      'OIDC_REQUIRED_GROUP is not set: every user of the identity provider can sign in'
    )
  }
}

export default { getConfig, warnIfNoGroup }
