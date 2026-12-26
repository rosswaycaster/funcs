#!/usr/bin/env node
// Local model pull helper wrapping `bin/funcs.mjs pull`.
// Defaults to pulling `light` + `intent` models into `site/funcs/`.

import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const CLI = path.join(ROOT, 'bin', 'funcs.mjs')

const userArgs = process.argv.slice(2)
let hasOut = false
let hasTier = false

for (let i = 0; i < userArgs.length; i++) {
  const arg = userArgs[i]
  if (arg === '--out' || arg.startsWith('--out=')) {
    hasOut = true
    if (arg === '--out') i++
  } else if (arg === '--source' || arg.startsWith('--source=')) {
    if (arg === '--source') i++
  } else if (!arg.startsWith('-')) {
    hasTier = true
  }
}

const pullArgs = ['pull']
if (!hasTier) pullArgs.push('light', 'intent')
pullArgs.push(...userArgs)
if (!hasOut) pullArgs.push('--out', path.join(ROOT, 'site', 'funcs'))

const res = spawnSync(process.execPath, [CLI, ...pullArgs], {
  cwd: ROOT,
  stdio: 'inherit'
})

process.exit(res.status ?? 1)
