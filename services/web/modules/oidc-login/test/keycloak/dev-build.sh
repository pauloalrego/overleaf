#!/usr/bin/env bash
# Builds the frontend bundle (public/) so the dev instance renders in a browser.
# Under Yarn PnP, Babel's own resolver cannot find presets/plugins by name, so
# this temporarily rewrites services/web/babel.config.cjs to resolve them with
# require.resolve and restores the file (git checkout) afterwards. Takes ~2 min.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WEB="$(cd "$HERE/../../../.." && pwd)"
ROOT="$(cd "$WEB/../.." && pwd)"
cd "$WEB"
trap 'git checkout -- babel.config.cjs; rm -rf .cache' EXIT
python3 - <<'PY'
s = open('babel.config.cjs').read()
s = s.replace('module.exports = {', 'const cfg = {', 1)
s += """
const res = (kind, n) => {
  if (n === 'macros') return require.resolve('babel-plugin-macros')
  const m = n.match(/^@babel\\/(.*)$/)
  const full = m && !n.includes('plugin-') && !n.includes('preset-') ? `@babel/${kind}-${m[1]}` : n
  return require.resolve(full)
}
const fix = (kind, list) => list.map(e => Array.isArray(e)
  ? [typeof e[0] === 'string' ? res(kind, e[0]) : e[0], ...e.slice(1).map(o => o && o.plugins ? { ...o, plugins: fix('plugin', o.plugins) } : o)]
  : typeof e === 'string' ? res(kind, e) : e)
cfg.presets = fix('preset', cfg.presets)
cfg.plugins = fix('plugin', cfg.plugins)
module.exports = cfg
"""
open('babel.config.cjs', 'w').write(s)
PY
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NODE_OPTIONS="--require $ROOT/.pnp.cjs --import $ROOT/.pnp.register.mjs" \
  npx -y corepack@latest yarn webpack:production
