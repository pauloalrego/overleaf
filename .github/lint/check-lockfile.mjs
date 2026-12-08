#!/usr/bin/env node
// Verify that the yarn.lock changes made by a branch are exactly what Yarn
// would generate itself.
//
// Why not `yarn install --immutable`? The yarn.lock in the public Overleaf
// repository is a snapshot of upstream's private monorepo: it carries ~330
// entries that no public workspace needs, so even a pristine upstream checkout
// fails `--immutable` ("The lockfile would have been modified by this
// install"). That drift is not ours and cannot be fixed here without
// rewriting 4000 lines of yarn.lock.
//
// Instead, this script compares three versions of the lockfile:
//   base      the lockfile at the merge base with upstream (argument 1)
//   head      the lockfile as committed on this branch
//   resolved  the lockfile after `yarn install --mode=update-lockfile`
//             (run before this script; it rewrites yarn.lock in the work tree)
// Every lock entry this branch added or changed (head vs base) must be present
// with identical content in `resolved`, and every entry it removed must be
// absent from `resolved`. Unrelated drift (base vs resolved) is only reported.
//
// Usage: node .github/lint/check-lockfile.mjs <base-ref>

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const baseRef = process.argv[2]
if (!baseRef) {
  console.error('usage: check-lockfile.mjs <base-ref>')
  process.exit(2)
}

function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
}

// Entries are keyed by a comma separated descriptor list. Yarn may merge or
// split these lists, so index every entry by each single descriptor.
function descriptorsOf(headerLine) {
  return headerLine
    .replace(/:$/, '')
    .split(', ')
    .map(descriptor => descriptor.replace(/^"|"$/g, ''))
}

function parse(text) {
  const index = new Map()
  for (const block of text.split(/\n\n+/)) {
    const trimmed = block.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const [header, ...rest] = trimmed.split('\n')
    const content = rest.join('\n')
    for (const descriptor of descriptorsOf(header)) {
      index.set(descriptor, content)
    }
  }
  return index
}

const base = parse(git('show', `${baseRef}:yarn.lock`))
const head = parse(git('show', 'HEAD:yarn.lock'))
const resolved = parse(readFileSync('yarn.lock', 'utf8'))

const problems = []
let checked = 0
for (const [descriptor, content] of head) {
  if (base.get(descriptor) === content) continue
  checked++
  const actual = resolved.get(descriptor)
  if (actual === undefined) {
    problems.push(`missing after install: ${descriptor}`)
  } else if (actual !== content) {
    problems.push(`differs from what yarn resolves: ${descriptor}`)
  }
}
for (const descriptor of base.keys()) {
  if (!head.has(descriptor) && resolved.has(descriptor)) {
    problems.push(`removed on the branch but still resolved: ${descriptor}`)
  }
}

let drift = 0
for (const [descriptor, content] of base) {
  if (resolved.get(descriptor) !== content) drift++
}

console.log(`Lock descriptors added or changed by this branch: ${checked}`)
console.log(`Unrelated upstream drift (informational): ${drift} descriptors`)
if (problems.length > 0) {
  console.error('\nyarn.lock does not match what `yarn install` produces:')
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error(
    '\nRegenerate it inside a Linux container: yarn install --mode=skip-build'
  )
  process.exit(1)
}
console.log('OK: the branch changes to yarn.lock match what yarn resolves.')
