import OError from '@overleaf/o-error'

class OidcNoEmailError extends OError {}

class OidcEmailUnverifiedError extends OError {}

class OidcIdentityConflictError extends OError {}

class OidcCallbackError extends OError {}

export {
  OidcNoEmailError,
  OidcEmailUnverifiedError,
  OidcIdentityConflictError,
  OidcCallbackError,
}
