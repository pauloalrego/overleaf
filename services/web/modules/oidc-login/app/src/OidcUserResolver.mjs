import crypto from 'node:crypto'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import ThirdPartyIdentityManager from '../../../../app/src/Features/User/ThirdPartyIdentityManager.mjs'
import Features from '../../../../app/src/infrastructure/Features.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import UserCreator from '../../../../app/src/Features/User/UserCreator.mjs'
import { User } from '../../../../app/src/models/User.mjs'
import {
  OidcNoEmailError,
  OidcEmailUnverifiedError,
  OidcIdentityConflictError,
} from './OidcErrors.mjs'

const MONGO_DUPLICATE_KEY = 11000

/**
 * @typedef {object} OidcClaims
 * @property {string} sub
 * @property {string} [email]
 * @property {boolean} [email_verified]
 * @property {string} [given_name]
 * @property {string} [family_name]
 * @property {string} [name]
 */

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isDuplicateKey(err) {
  return /** @type {{ code?: number }} */ (err)?.code === MONGO_DUPLICATE_KEY
}

/**
 * @param {string} providerId
 * @param {string} sub
 */
function buildIdentity(providerId, sub) {
  return { providerId, externalUserId: sub, externalData: {} }
}

/**
 * Looks up the user that already has this `sub` linked under the provider.
 *
 * @returns {Promise<object | null>}
 */
async function findLinkedUser(providerId, sub) {
  try {
    return await ThirdPartyIdentityManager.promises.getUser(providerId, sub)
  } catch (err) {
    if (err instanceof Errors.ThirdPartyUserNotFoundError) {
      return null
    }
    throw err
  }
}

/**
 * @param {{ email?: string, emails?: Array<{ email: string, confirmedAt?: Date }> }} localUser
 * @param {string} email normalized e-mail that matched the account
 * @returns {boolean}
 */
function isLocalEmailTrusted(localUser, email) {
  const entry = (localUser.emails || []).find(e => e.email === email)
  if (entry && entry.confirmedAt) {
    return true
  }
  const isPrimary = (localUser.email || '').trim().toLowerCase() === email
  return isPrimary && !Features.hasFeature('registration')
}

async function linkIdentity(user, providerId, sub) {
  let result
  try {
    result = await User.updateOne(
      {
        _id: user._id,
        'thirdPartyIdentifiers.providerId': { $ne: providerId },
      },
      { $push: { thirdPartyIdentifiers: buildIdentity(providerId, sub) } }
    ).exec()
  } catch (err) {
    if (isDuplicateKey(err)) {
      throw new OidcIdentityConflictError('identity already linked', {
        providerId,
      })
    }
    throw err
  }
  if (!result || result.modifiedCount !== 1) {
    // another identity was linked for this provider in the meantime
    throw new OidcIdentityConflictError('identity link was not applied', {
      providerId,
    })
  }
}

async function createUser(claims, email, providerId, emailVerified) {
  const attributes = {
    email,
    first_name: claims.given_name || claims.name || undefined,
    last_name: claims.family_name || '',
    analyticsId: crypto.randomUUID(),
    thirdPartyIdentifiers: [buildIdentity(providerId, claims.sub)],
  }
  try {
    return await UserCreator.promises.createNewUser(
      attributes,
      emailVerified ? { confirmedAt: new Date() } : {}
    )
  } catch (err) {
    if (isDuplicateKey(err)) {
      throw new OidcIdentityConflictError('user already exists', {
        providerId,
      })
    }
    throw err
  }
}

/**
 * Resolves the Overleaf user for the claims of a validated ID token.
 *
 * @param {OidcClaims} claims
 * @param {{ providerId: string, assumeEmailVerified: boolean }} opts
 * @returns {Promise<{ user: object, outcome: 'login' | 'linked' | 'created' }>}
 */
async function resolveUser(claims, { providerId, assumeEmailVerified }) {
  const linkedUser = await findLinkedUser(providerId, claims.sub)
  if (linkedUser) {
    return { user: linkedUser, outcome: 'login' }
  }

  const email = (claims.email || '').trim().toLowerCase()
  if (!email) {
    throw new OidcNoEmailError('no email claim in id token', { providerId })
  }

  const emailVerified = claims.email_verified === true || assumeEmailVerified

  const localUser = await UserGetter.promises.getUserByAnyEmail(email)
  if (!localUser) {
    const user = await createUser(claims, email, providerId, emailVerified)
    return { user, outcome: 'created' }
  }

  const existingIdentity = (localUser.thirdPartyIdentifiers || []).find(
    identity => identity.providerId === providerId
  )
  if (existingIdentity && existingIdentity.externalUserId !== claims.sub) {
    throw new OidcIdentityConflictError(
      'email is linked to a different identity',
      { providerId }
    )
  }

  // The IdP verifying the address is not enough: the local account must hold
  // it too, otherwise an attacker could add the victim's address to their own
  // account (unconfirmed secondary) or pre-register it (unconfirmed primary)
  // and receive the victim's login.
  // - Secondary address: always requires confirmedAt.
  // - Primary address: requires confirmedAt, except when public registration
  //   is closed. Admin-created CE accounts never get confirmedAt, and with
  //   registration closed primary addresses only exist on admin-created
  //   accounts, so they are trusted.
  if (!emailVerified || !isLocalEmailTrusted(localUser, email)) {
    throw new OidcEmailUnverifiedError('email is not verified', {
      providerId,
    })
  }

  await linkIdentity(localUser, providerId, claims.sub)
  return { user: localUser, outcome: 'linked' }
}

export { resolveUser }
