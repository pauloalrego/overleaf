import logger from '@overleaf/logger'
import OidcConfig from './OidcConfig.mjs'
import OidcController from './OidcController.mjs'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'

export default {
  apply(webRouter) {
    if (!OidcConfig.getConfig()) {
      return
    }
    logger.debug({}, 'Init OIDC login router')

    webRouter.get('/auth/oidc', OidcController.start)
    webRouter.get('/auth/oidc/callback', OidcController.callback)

    AuthenticationController.addEndpointToLoginWhitelist('/auth/oidc')
    AuthenticationController.addEndpointToLoginWhitelist('/auth/oidc/callback')
  },
}
