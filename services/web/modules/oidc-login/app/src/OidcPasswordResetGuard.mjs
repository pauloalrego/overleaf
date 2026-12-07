import OidcConfig from './OidcConfig.mjs'

const REFUSAL_TEXT =
  'Password reset is disabled. Please manage your password with your single sign-on provider.'

/**
 * The provider password URL is operator-supplied config; only http(s) URLs
 * are used as a redirect target.
 *
 * @param {string | undefined} url
 * @returns {string | undefined}
 */
function safePasswordUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : undefined
}

/**
 * Route middleware for the password reset self-service routes, which would
 * otherwise log a user in with only an emailed token.
 *
 * - 'page' (GET /user/password/reset and /user/password/set): when OIDC is on,
 *   redirect to the provider password URL, or to /login when none is usable.
 * - 'submit' (the POST routes): when OIDC is on, refuse with 403 JSON.
 *
 * Both are no-ops when OIDC is off. The configuration is read per request.
 *
 * @param {'page' | 'submit'} kind
 * @returns {import('express').RequestHandler}
 */
function passwordReset(kind) {
  if (kind !== 'page' && kind !== 'submit') {
    throw new Error(`unknown password reset kind: ${kind}`)
  }
  return function oidcPasswordResetGuard(req, res, next) {
    const config = OidcConfig.getConfig()
    if (!config) {
      return next()
    }
    if (kind === 'page') {
      return res.redirect(302, safePasswordUrl(config.passwordUrl) || '/login')
    }
    return res
      .status(403)
      .json({ message: { type: 'error', text: REFUSAL_TEXT } })
  }
}

export default { passwordReset }
