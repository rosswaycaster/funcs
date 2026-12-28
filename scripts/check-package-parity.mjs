// Compare a real consumer install with the staged website on identical, fresh
// Playground inputs. Both sides use WASM and start without learned corrections.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const [consumer, models, site = '.site-build'] = process.argv.slice(2)
if (!consumer || !models) {
  throw Error('Usage: node scripts/check-package-parity.mjs <app-dir> <model-dir> [site-dir]')
}
const app = resolve(consumer)
const installed = join(app, 'node_modules/@rosswaycaster/funcs')
const load = path => import(pathToFileURL(path))
const siteFile = file => join(resolve(site), file)
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const version = read(join(installed, 'package.json')).version
const entry = fileURLToPath(execFileSync(process.execPath, [
  '--input-type=module', '-e', "console.log(import.meta.resolve('@rosswaycaster/funcs'))"
], { cwd: app, encoding: 'utf8' }).trim())
assert.equal(entry, join(installed, 'dist/index.mjs'), 'Expected a local npm installation')
const { SYNC_EXTRACT_PRESETS, SYNC_EXTRACT_SCHEMA, CARTRIDGE_DOMAINS, PALETTE_COMMANDS, INTENT_PRESETS } =
  await load(siteFile('site/data/demos.mjs'))
const commands = PALETTE_COMMANDS.map(({id, label}) => ({id, label}))
const disabled = PALETTE_COMMANDS.flatMap((cmd, i) => cmd.disabled ? [i] : [])

async function run(api, assets) {
  api.configure({ modelDir: resolve(models), backend: 'wasm' })
  const results = new Map()
  for (const {label, text} of SYNC_EXTRACT_PRESETS) {
    results.set('notes / ' + label, api.extract(text, SYNC_EXTRACT_SCHEMA))
  }
  for (const {id, schema, file, presets} of CARTRIDGE_DOMAINS) {
    const instance = await api.extract.create(schema, {tier: 'light', cartridge: assets ? join(assets, file) : id})
    try {
      for (const {label, text} of presets) results.set(id + ' / ' + label, await instance.run(text))
    } finally {
      instance.dispose()
    }
  }
  const palette = await api.intent.create(commands, {cartridge: assets ? join(assets, 'intent-editor.func') : 'editor'})
  try {
    for (const {label, q} of INTENT_PRESETS) {
      results.set('intent / ' + label, await palette.run(q, {disabled}))
    }
  } finally {
    palette.dispose()
  }
  // Compare the observable JSON, including nested fields, source offsets and issues.
  return new Map(Array.from(results, ([key, value]) => [key, JSON.parse(JSON.stringify(value))]))
}

const expected = await run(await load(siteFile('dist/index.mjs')), siteFile('cartridges'))
const actual = await run(await load(entry))
const differences = []
for (const [key, value] of expected) {
  const result = actual.get(key)
  if (isDeepStrictEqual(value, result)) continue
  const keys = new Set([...Object.keys(value), ...Object.keys(result)])
  const changed = [...keys].filter(k => !isDeepStrictEqual(value[k], result[k]))
  differences.push(key + ' (' + changed.join(', ') + ')')
}
console.log('Funcs ' + version + ' matched ' + (expected.size - differences.length) + '/' + expected.size + ' Playground examples.')
if (differences.length) {
  console.error(differences.join('\n'))
  process.exitCode = 1
}
