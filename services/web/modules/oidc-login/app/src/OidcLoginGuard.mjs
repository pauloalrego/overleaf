import OidcConfig from './OidcConfig.mjs'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'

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

/**
 * Audit methods (AuthenticationController.setAuditInfo) under which a user is
 * logged in on the strength of a local password: 'Password login' (passport
 * login, both /login and /login/legacy) and 'Password reset, set new password'
 * (PasswordResetController.setNewUserPassword). OIDC logins use 'OIDC login'.
 */
const PASSWORD_AUDIT_METHODS = Object.freeze([
  'Password login',
  'Password reset, set new password',
])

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
 * preFinishLogin hook, deny by default while OIDC is on: a non-admin may not
 * finish a password-based login (see PASSWORD_AUDIT_METHODS), whichever route
 * or flag got us here, and so can never get a session from a local password.
 * Requests flagged by the legacy route are refused for non-admins as well.
 * An absent or unknown audit method is not a password login and passes.
 * Runs before req.login and the audit log entry.
 *
 * @param {any} req
 * @param {any} res
 * @param {{ isAdmin?: boolean } | null | undefined} user
 * @returns {Promise<{ doNotFinish: true } | undefined>}
 */
async function preFinishLogin(req, res, user) {
  if (!OidcConfig.getConfig()) {
    return undefined
  }
  const method = AuthenticationController.getAuditInfo(req)?.method
  const passwordBased =
    Boolean(req.oidcLegacyPasswordLogin) ||
    (typeof method === 'string' && PASSWORD_AUDIT_METHODS.includes(method))
  if (!passwordBased || isLocalAdmin(user)) {
    return undefined
  }
  refuse(res)
  return { doNotFinish: true }
}

export default {
  PASSWORD_AUDIT_METHODS,
  isLocalAdmin,
  passwordLogin,
  preFinishLogin,
}
