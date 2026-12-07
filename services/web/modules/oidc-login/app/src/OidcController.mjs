import Path from 'node:path'
import logger from '@overleaf/logger'
import OidcConfig from './OidcConfig.mjs'
import { buildAuthorizationUrl, completeCallback } from './OidcClient.mjs'
import { hasRequiredGroup } from './OidcGroupCheck.mjs'
import { resolveUser } from './OidcUserResolver.mjs'
import {
  OidcNoEmailError,
  OidcEmailUnverifiedError,
  OidcIdentityConflictError,
  OidcCallbackError,
} from './OidcErrors.mjs'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'

const ERROR_VIEW = Path.resolve(import.meta.dirname, '../views/oidc-error')

/**
 * @param {import('express').Response} res
 * @param {number} status
 * @param {string} messageKey translation key shown on the error page
 */
function renderError(res, status, messageKey) {
  res.status(status)
  res.render(ERROR_VIEW, { title: 'login', messageKey })
}

/**
 * Maps a login failure to the HTTP status and message of the error page.
 *
 * @param {unknown} err
 * @returns {{ status: number, messageKey: string } | null} null when the
 *   error is not an expected OIDC failure
 */
function classifyError(err) {
  if (err instanceof OidcEmailUnverifiedError) {
    return { status: 403, messageKey: 'oidc_email_unverified' }
  }
  if (err instanceof OidcIdentityConflictError) {
    return { status: 403, messageKey: 'oidc_account_conflict' }
  }
  if (err instanceof OidcNoEmailError) {
    return { status: 403, messageKey: 'oidc_login_error' }
  }
  if (err instanceof OidcCallbackError) {
    return { status: 400, messageKey: 'oidc_login_error' }
  }
  return null
}

/**
 * Redirects the browser to the identity provider.
 */
async function start(req, res) {
  if (SessionManager.getLoggedInUserId(req.session)) {
    return res.redirect('/project')
  }
  const config = OidcConfig.getConfig()
  let url
  try {
    url = await buildAuthorizationUrl(req, config)
  } catch (err) {
    logger.error({ err }, 'failed to start OIDC login')
    return renderError(res, 502, 'oidc_login_error')
  }
  res.redirect(url)
}

/**
 * Completes the login at the redirect URI of the identity provider.
 */
async function callback(req, res, next) {
  const config = OidcConfig.getConfig()
  try {
    const claims = await completeCallback(req, config)

    if (
      config.requiredGroup &&
      !hasRequiredGroup(claims, {
        groupsClaim: config.groupsClaim,
        requiredGroup: config.requiredGroup,
      })
    ) {
      logger.warn({ sub: claims.sub }, 'OIDC login rejected: group missing')
      return renderError(res, 403, 'oidc_group_required')
    }

    const { user, outcome } = await resolveUser(claims, {
      providerId: config.providerId,
      assumeEmailVerified: config.assumeEmailVerified,
    })

    if (outcome === 'linked' || outcome === 'created') {
      await UserAuditLogHandler.promises.addEntry(
        user._id,
        'link-sso',
        user._id,
        req.ip,
        { providerId: config.providerId }
      )
    }

    // 'linked' returns a raw driver document, the other outcomes a Mongoose
    // document: always hand finishLogin the same kind of object
    const freshUser = await UserGetter.promises.getUser(user._id)

    AuthenticationController.setAuditInfo(req, { method: 'OIDC login' })
    // The post-login redirect set before the round trip stays in the session,
    // finishLogin reads it and req.login keeps it (keepSessionInfo)
    AuthenticationController.finishLogin(freshUser, req, res, next)
  } catch (err) {
    const mapped = classifyError(err)
    if (!mapped) {
      return next(err)
    }
    logger.warn({ err }, 'OIDC login rejected')
    renderError(res, mapped.status, mapped.messageKey)
  }
}

export default { start, callback }
