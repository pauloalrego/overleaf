import logger from '@overleaf/logger'
import OidcConfig from './app/src/OidcConfig.mjs'
import OidcRouter from './app/src/OidcRouter.mjs'

/** @import { WebModule } from "../../types/web-module" */

const config = OidcConfig.getConfig()
if (config) {
  OidcConfig.warnIfNoGroup(config, logger)
}

/** @type {WebModule} */
const OidcLoginModule = {
  router: OidcRouter,
  hooks: {},
}

export default OidcLoginModule
