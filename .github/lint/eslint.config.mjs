// ESLint flat config for the files owned by this fork (OIDC login module,
// deployment tooling, and the small core patches that wire the module in).
//
// Upstream Overleaf's own ESLint configuration is not part of the public
// repository, so this file is authored here. It only uses packages that are
// already installed in the workspace (see the root package.json devDependencies).
//
// Run from the repository root:
//   yarn eslint -c .github/lint/eslint.config.mjs --max-warnings 0 <paths>
// See .github/lint/README.md.

import js from '@eslint/js'
import globals from 'globals'
import prettier from 'eslint-config-prettier'
import tsPlugin from '@typescript-eslint/eslint-plugin'
import tsParser from '@typescript-eslint/parser'
import vitest from '@vitest/eslint-plugin'
import chaiFriendly from 'eslint-plugin-chai-friendly'
import overleaf from '@overleaf/eslint-plugin'

// The only files linted by this config. Anything else is ignored on purpose:
// upstream code is not linted here (upstream's rule set is not available).
const OWNED = {
  oidc: ['services/web/modules/oidc-login/**/*.{js,mjs,ts}'],
  deploy: ['deploy/**/*.{js,mjs}'],
  // Whole-file lint of upstream files that we only patched in a few lines.
  // Large upstream files (router.mjs, UserPagesController.mjs and its test,
  // password-section.tsx) are left out on purpose: upstream's own lint
  // configuration is not available, so they report pre-existing findings
  // (unused express `next` arguments, disable directives for react plugins
  // that are not installed here) that are not ours to fix.
  corePatches: [
    'services/web/app/src/Features/PasswordReset/PasswordResetRouter.mjs',
    'services/web/app/src/infrastructure/Features.mjs',
    'services/web/config/settings.defaults.js',
    'services/web/frontend/js/utils/meta.ts',
    'services/web/test/unit/src/PasswordReset/PasswordResetRouter.test.mjs',
    'services/web/test/unit/src/Settings/Settings.test.mjs',
    'services/web/test/unit/src/User/LoginView.test.mjs',
    'services/web/test/unit/src/infrastructure/Features.test.mjs',
    'services/web/test/frontend/features/settings/components/password-section.test.tsx',
  ],
}

const ALL = [...OWNED.oidc, ...OWNED.deploy, ...OWNED.corePatches]

const COMMONJS_FILES = [
  'services/web/config/settings.defaults.js',
  'services/web/modules/oidc-login/**/*.js',
  'deploy/**/*.js',
]
const TS_FILES = [
  'services/web/modules/oidc-login/**/*.ts',
  'services/web/frontend/js/utils/meta.ts',
  'services/web/test/frontend/features/settings/components/password-section.test.tsx',
]

const vitestUnitTests = ALL.filter(f =>
  /test\/unit\/.*\.test\.mjs$|test\/unit\/\*\*/.test(f)
).concat('services/web/modules/oidc-login/test/unit/**/*.mjs')
const mochaTests = [
  'services/web/modules/oidc-login/test/acceptance/**/*.{js,mjs}',
  'services/web/modules/oidc-login/test/keycloak/**/*.{js,mjs}',
]

export default [
  // Lint nothing but the owned files, even when ESLint is run on `.`.
  {
    name: 'fork/ignores',
    ignores: ['**/*', '!**/', ...ALL.map(pattern => `!${pattern}`)],
  },

  {
    name: 'fork/base',
    files: ALL,
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: { '@overleaf': overleaf },
    ...js.configs.recommended,
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': [
        'error',
        { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
      '@overleaf/no-throw-in-callback': 'error',
    },
  },

  // Plain CommonJS settings files (settings.*.js are loaded with require()).
  {
    name: 'fork/commonjs',
    files: COMMONJS_FILES,
    languageOptions: { sourceType: 'commonjs' },
  },

  // Deliberately NOT enabled: @overleaf/no-raw-req-access. It enforces
  // upstream's parseReq() (zod) convention for request input. The OIDC callback
  // must treat the whole query string as an opaque set of parameters forwarded
  // to openid-client, and validates the fields it reads itself (typeof / state
  // comparison), so adopting the rule would mean rewriting the callback logic.

  // TypeScript / TSX (core patches only).
  {
    name: 'fork/typescript',
    files: TS_FILES,
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser },
    },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      'no-unused-vars': 'off',
      'no-undef': 'off', // handled by the TypeScript compiler
      '@typescript-eslint/no-unused-vars': [
        'error',
        { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
    },
  },

  // Vitest unit tests.
  {
    name: 'fork/vitest',
    files: vitestUnitTests,
    plugins: { vitest },
    languageOptions: { globals: { ...globals.node } },
    rules: {
      ...vitest.configs.recommended.rules,
      // The suites use chai-style assertions (expect(x).to.equal(y)) and
      // assert through helpers, which these two rules cannot follow.
      'vitest/valid-expect': 'off',
      'vitest/expect-expect': 'off',
      'vitest/no-identical-title': 'error',
      'vitest/no-focused-tests': 'error',
      'vitest/no-disabled-tests': 'error',
    },
  },
  {
    name: 'fork/vitest-frontend',
    files: [
      'services/web/test/frontend/features/settings/components/password-section.test.tsx',
    ],
    plugins: { vitest },
    rules: {
      'vitest/no-focused-tests': 'error',
      'vitest/no-identical-title': 'error',
    },
  },

  // Mocha acceptance tests (chai expressions such as `expect(x).to.be.true`).
  {
    name: 'fork/mocha',
    files: mochaTests,
    plugins: { 'chai-friendly': chaiFriendly },
    languageOptions: { globals: { ...globals.node, ...globals.mocha } },
    rules: {
      'no-unused-expressions': 'off',
      'chai-friendly/no-unused-expressions': 'error',
      'no-restricted-properties': [
        'error',
        { object: 'describe', property: 'only' },
        { object: 'it', property: 'only' },
      ],
    },
  },

  prettier,
]
