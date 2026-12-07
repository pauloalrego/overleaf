import OidcConfig from './OidcConfig.mjs'

const REFUSAL_TEXT =
  'Password login is disabled. Please sign in with single sign-on.'

/**
 * Admin check for the break-glass legacy login. This deliberately reads the
 * user document's own flag instead of AdminAuthorizationHelper.hasAdminAccess:
 * hasAdminAccess returns false for everyone unless
 * Settings.adminPrivilegeAvailable (ADMIN_PRIVILEGE_AVAILABLE=true) is set,
 * which is not the default in Overleaf CE and would lock out all legacy logins.
 *
 * @param {{ isAdmin?: boolean } | null | undefined} user
 * @returns {boolean}
 */
function isLocalAdmin(user) {
  return user?.isAdmin === true
}

function refuse(res) {
  return res
    .status(403)
    .json({ message: { type: 'error', text: REFUSAL_TEXT } })
}

/**
 * Route middleware for the two password login routes.
 *
 * - 'login': when OIDC is on, refuse before any password check.
 * - 'legacy': when OIDC is on, flag the request so that the preFinishLogin
 *   hook can refuse non-admins once the password is verified, before a
 *   session is created.
 *
 * Both are no-ops when OIDC is off.
 *
 * @param {'login' | 'legacy'} kind
 * @returns {import('express').RequestHandler}
 */
function passwordLogin(kind) {
  if (kind !== 'login' && kind !== 'legacy') {
    throw new Error(`unknown password login kind: ${kind}`)
  }
  return function oidcPasswordLoginGuard(req, res, next) {
    if (!OidcConfig.getConfig()) {
      return next()
    }
    if (kind === 'login') {
      return refuse(res)
    }
    req.oidcLegacyPasswordLogin = true
    next()
  }
}

/**
 * preFinishLogin hook: on the legacy route, only local admins may finish a
 * password login while OIDC is on. Runs before req.login and the audit log
 * entry, so a refused user never gets a session.
 *
 * @param {any} req
 * @param {any} res
 * @param {{ isAdmin?: boolean }} user
 * @returns {Promise<{ doNotFinish: true } | undefined>}
 */
async function preFinishLogin(req, res, user) {
  if (!req.oidcLegacyPasswordLogin || !OidcConfig.getConfig()) {
    return undefined
  }
  if (isLocalAdmin(user)) {
    return undefined
  }
  refuse(res)
  return { doNotFinish: true }
}

export default { isLocalAdmin, passwordLogin, preFinishLogin }
