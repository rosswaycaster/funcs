import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import { fitIntent } from '../../src/train-intent.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

// Use the actual package layout with tiny model stand-ins, so these tests
// exercise the complete CLI even on a machine with no models or network.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'funcs-mobile-setup-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cli = join(root, 'bin', 'funcs-mobile.mjs')
  const source = join(root, 'mirror')
  const dir = join(root, 'funcs')
  mkdirSync(join(root, 'bin'))
  mkdirSync(join(root, 'dist'))
  copyFileSync(new URL('../dist/intent-head.mjs', import.meta.url), join(root, 'dist/intent-head.mjs'))
  mkdirSync(source)
  copyFileSync(new URL('../bin/funcs-mobile.mjs', import.meta.url), cli)
  const catalog = JSON.parse(readFileSync(new URL('../models.manifest.json', import.meta.url)))
  catalog.mirrors = []
  for (const entry of [...Object.values(catalog.models), ...Object.values(catalog.vocabs), catalog.cartridges.editor]) {
    const data = Buffer.from('fixture ' + entry.file)
    Object.assign(entry, { rawBytes: data.length, sha256: sha256(data) })
    writeFileSync(join(source, entry.file), data)
  }
  writeFileSync(join(root, 'models.manifest.json'), JSON.stringify(catalog))
  function run(args, failure) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
    assert.equal(status, failure ? 1 : 0, stdout + stderr)
    if (failure) assert.match(stderr, failure)
    return stdout
  }
  const setup = (args = [], failure) => run(['setup', '--source', source, ...args], failure)
  const start = args => promisify(execFile)(process.execPath, [cli, ...args], { cwd: root })
  return { root, dir, source, run, setup, start }
}

test('mobile setup defaults to Light and intent, supports offline reuse and verifies the installed copy', t => {
  const { dir, source, run, setup } = fixture(t)
  assert.match(run(['--help']), /setup --task/)
  setup()
  assert.deepEqual(readdirSync(dir).sort(), [
    'editor.func', 'ettin.vocab.json', 'intent.base.func', 'light.base.func', 'minilm6.vocab.txt'
  ])
  writeFileSync(join(dir, 'custom.func'), 'keep me')
  rmSync(source, { recursive: true })
  assert.match(run(['setup']), /Reusing/)
  assert.equal(readFileSync(join(dir, 'custom.func'), 'utf8'), 'keep me')
  run(['verify'])
  writeFileSync(join(dir, 'light.base.func'), 'unrelated file')
  run(['verify'], /mismatch for light.base.func/)
  run(['setup'], /Different file already exists/)
  assert.equal(readFileSync(join(dir, 'light.base.func'), 'utf8'), 'unrelated file')
})

test('all models share one extraction vocabulary and a failed download leaves no partial files', t => {
  const { dir, source, run, setup, root } = fixture(t)
  setup(['all', '--out', 'models'])
  run(['verify', 'models'])
  assert.equal(readdirSync(join(root, 'models')).length, 7)
  setup(['typo'], /Choose light/)
  writeFileSync(join(source, 'ettin.vocab.json'), 'damaged')
  setup(['light'], /mismatch for ettin.vocab.json/)
  assert.deepEqual(readdirSync(dir), [])
  run(['verify'], /No base models/)
})

test('demo setup installs only the bundled coffee task alongside the selected models', t => {
  const { root, dir, setup, run } = fixture(t)
  cpSync(new URL('../example/coffee/', import.meta.url), join(root, 'example', 'coffee'), { recursive: true })
  setup(['--demo', '--task', 'missing'], /either --demo or --task/)
  setup(['pro', '--demo'], /requires Light/)
  assert.match(setup(['--demo']), /extract.create\('coffee.mobile.json'/)
  assert.deepEqual(readdirSync(dir).sort(), [
    'coffee.mobile.json', 'editor.func', 'ettin.vocab.json', 'intent.base.func',
    'light-coffee.func', 'light.base.func', 'minilm6.vocab.txt'
  ])
  run(['verify'])
  setup(['light', '--demo', '--out', 'coffee-only'])
  run(['verify', 'coffee-only'])
  assert.ok(!existsSync(join(root, 'coffee-only', 'intent.base.func')))
})

test('one Trainer download unpacks to a small schema and its cartridge', t => {
  const { root, dir, setup, run } = fixture(t)
  const task = JSON.parse(readFileSync(new URL('../example/coffee/coffee.mobile.json', import.meta.url)))
  const bytes = readFileSync(new URL('../example/coffee/light-coffee.func', import.meta.url))
  const input = join(root, 'coffee.mobile.json')
  const install = cartridgeBase64 => writeFileSync(input, JSON.stringify({ ...task, cartridgeBase64 }))
  install('broken!')
  setup(['--task', input], /Invalid cartridge encoding/)
  install(Buffer.from('truncated').toString('base64'))
  setup(['--task', input], /Invalid cartridge/)
  install(bytes.toString('base64'))
  setup(['--task', input])
  assert.deepEqual(readFileSync(join(dir, 'light-coffee.func')), bytes)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'coffee.mobile.json'))), task)
  run(['verify'])
})

test('command tasks validate the encoder, command order and bytes from both training paths', t => {
  const { root, dir, setup, run } = fixture(t)
  const commands = [{ id: 'mute', label: 'Mute mic' }, { id: 'chat', label: 'Open chat' }]
  const rows = commands.map(c => ({ input: c.label, output: c.id }))
  const bytes = Buffer.from(fitIntent(commands, rows, text => {
    const vector = new Float32Array(384)
    vector[commands.findIndex(c => c.label === text)] = 1
    return vector
  }))
  const file = 'intent-calls.func'
  const task = { commands, files: { intent: file } }
  const download = join(root, 'calls.mobile.json')
  const write = overrides => writeFileSync(download, JSON.stringify({
    ...task, cartridgeBase64: bytes.toString('base64'), ...overrides
  }))
  write()
  setup(['light', '--task', download], /No matching cartridge/)
  setup(['--task', download], /Invalid intent cartridge or model/)
  // Bind the test Cartridge to the tiny fixture model. Runtime tests use real weights.
  const catalogPath = join(root, 'models.manifest.json')
  const catalog = JSON.parse(readFileSync(catalogPath))
  const encoder = JSON.parse(readFileSync(new URL('../models.manifest.json', import.meta.url))).models.intent.sha256
  bytes.write(catalog.models.intent.sha256, bytes.indexOf(encoder))
  bytes.writeUInt32LE(crc32(bytes.subarray(0, -4)), bytes.length - 4)
  write({ commands: commands.toReversed() })
  setup(['--task', download], /Mismatched commands/)
  write({ schema: {} })
  setup(['--task', download], /single intent/)
  write({ files: { intent: '../intent-calls.func' } })
  setup(['--task', download], /Invalid model or cartridge filename/)
  write()
  assert.match(setup(['--task', download]), /intent.create\('calls.mobile.json'\)/)
  const installed = join(dir, 'calls.mobile.json')
  assert.deepEqual(JSON.parse(readFileSync(installed)), task)
  assert.deepEqual(readFileSync(join(dir, file)), bytes)
  assert.ok(!existsSync(join(dir, 'light.base.func')))
  assert.match(run(['verify']), /Checked calls.mobile.json with intent-calls.func/)
  const folder = join(root, 'calls.trained')
  mkdirSync(folder)
  writeFileSync(join(folder, file), bytes)
  writeFileSync(join(folder, 'models.manifest.json'), JSON.stringify({ cartridges: {
    intent: { name: 'calls', base: 'intent', file, rawBytes: bytes.length, sha256: sha256(bytes) }
  } }))
  writeFileSync(join(folder, 'task.mjs'), 'throw Error("Never execute this module")')
  assert.match(setup(['--task', folder]), /Reusing calls.mobile.json/)
  copyFileSync(installed, join(folder, 'calls.mobile.json'))
  assert.match(setup(['--task', folder]), /Reusing intent-calls.func/)
  writeFileSync(installed, JSON.stringify({ ...task, commands: commands.slice(1) }))
  run(['verify'], /Mismatched commands/)
  copyFileSync(join(folder, 'calls.mobile.json'), installed)
  bytes[bytes.length - 1] ^= 1
  writeFileSync(join(dir, file), bytes)
  run(['verify'], /CRC32/)
  write()
  setup(['--task', download], /CRC32/)
  writeFileSync(join(folder, file), bytes)
  setup(['--task', folder], /mismatch for intent-calls.func/)
})

test('browser task imports require safe sibling names, correct model dimensions and intact payloads', t => {
  const { root, dir, setup, run } = fixture(t)
  const downloads = join(root, 'Downloads')
  mkdirSync(downloads)
  const input = join(downloads, 'birding.mobile.json')
  const cartridge = join(downloads, 'light-birding.func')
  const bytes = readFileSync(new URL('../example/coffee/light-coffee.func', import.meta.url))
  const schema = { species: { type: 'string' }, site: { type: 'string' }, count: { type: 'number' } }
  const task = { schema, files: { light: 'light-birding.func' } }
  writeFileSync(input, JSON.stringify(task))
  setup(['--task', input], /Missing .*light-birding.func/)
  writeFileSync(cartridge, bytes)
  setup(['--task', input])
  run(['verify'])
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'birding.mobile.json'))), task)
  setup(['--task', join(downloads, 'birding (1).mobile.json')], /Invalid trained task name/)
  writeFileSync(input, JSON.stringify({ schema, files: { light: '../light-birding.func' } }))
  setup(['--task', input], /Invalid model or cartridge filename/)
  writeFileSync(input, JSON.stringify({ schema, files: { pro: 'pro-birding.func' } }))
  writeFileSync(join(downloads, 'pro-birding.func'), bytes)
  setup(['--task', input], /Invalid cartridge/)
  writeFileSync(input, JSON.stringify(task))
  bytes[bytes.length - 1] ^= 1
  writeFileSync(cartridge, bytes)
  setup(['--task', input], /Invalid cartridge/)
  writeFileSync(cartridge, Buffer.alloc(256001))
  setup(['--task', input], /exceeds 256000 bytes/)
})

test('setup rejects symlinks at the destination and at individual output files', t => {
  const { dir, source, setup } = fixture(t)
  symlinkSync(source, dir, 'dir')
  setup(['light'], /symlink/i)
  unlinkSync(dir)
  mkdirSync(dir)
  symlinkSync(join(source, 'light.base.func'), join(dir, 'light.base.func'))
  setup(['light'], /symlink/i)
})

test('concurrent downloads retry the next mirror, never overwrite, and leave no staging files', async t => {
  const { root, source, dir, start, run } = fixture(t)
  let interfere = false
  const server = createServer((req, res) => {
    if (req.url.startsWith('/first/')) return res.end('wrong size')
    const file = req.url.split('/').at(-1)
    if (interfere && file === 'light.base.func') writeFileSync(join(dir, file), 'other app')
    const data = readFileSync(join(source, file))
    res.write(data.subarray(0, 1))
    setTimeout(() => res.end(data.subarray(1)), 20)
  })
  t.after(() => server.close())
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const manifest = join(root, 'models.manifest.json')
  const catalog = JSON.parse(readFileSync(manifest))
  const url = 'http://127.0.0.1:' + server.address().port
  catalog.mirrors = [url + '/first/', url + '/backup/']
  writeFileSync(manifest, JSON.stringify(catalog))
  const results = await Promise.all([start(['setup', 'light']), start(['setup', 'light'])])
  assert.ok(results.some(result => result.stderr.includes('next mirror')))
  assert.deepEqual(readdirSync(dir).sort(), ['ettin.vocab.json', 'light.base.func'])
  run(['verify'])
  rmSync(dir, { recursive: true })
  interfere = true
  await assert.rejects(start(['setup', 'light']), /mismatch for light.base.func/)
  assert.deepEqual(readdirSync(dir), ['light.base.func'])
  assert.equal(readFileSync(join(dir, 'light.base.func'), 'utf8'), 'other app')
})

test('trained tasks keep field order, select matching tiers and never execute generated JS', t => {
  const { root, dir, setup, run } = fixture(t)
  const task = join(root, 'trail.trained')
  mkdirSync(task)
  const cartridges = {}
  const files = {}
  for (const base of ['light', 'pro']) {
    const file = base + '-trail.func'
    const bytes = readFileSync(new URL('../../cartridges/' + base + '-booking.func', import.meta.url))
    writeFileSync(join(task, file), bytes)
    files[base] = file
    cartridges[base] = { base, name: 'trail', file, rawBytes: bytes.length, sha256: sha256(bytes) }
  }
  writeFileSync(join(task, 'models.manifest.json'), JSON.stringify({ cartridges }))
  const schema = Object.fromEntries(Array.from('zxcvbnmasdfg', key => [key, { type: 'string' }]))
  writeFileSync(join(task, 'task.mjs'),
    'export const schema = ' + JSON.stringify(schema, null, 2) + '\nconst files = new Map([])\n' +
    "import fs from 'node:fs'\nfs.writeFileSync('executed', 'oops')\n")
  setup(['pro', '--task', task])
  assert.ok(!existsSync(join(root, 'executed')))
  assert.deepEqual(readdirSync(dir).sort(), ['ettin.vocab.json', 'pro-trail.func', 'pro.base.func', 'trail.mobile.json'])
  assert.equal(JSON.stringify(JSON.parse(readFileSync(join(dir, 'trail.mobile.json')))),
    JSON.stringify({ schema, files: { pro: files.pro } }))
  run(['verify'])

  writeFileSync(join(task, 'trail.mobile.json'), JSON.stringify({ schema, files }))
  rmSync(join(task, 'task.mjs'))
  setup(['--task', task, '--out', 'both'])
  run(['verify', 'both'])
  writeFileSync(join(root, 'both', files.pro), 'corrupt')
  run(['verify', 'both'], /Invalid cartridge/)
  setup(['standard', '--task', task], /No matching cartridge/)
  writeFileSync(join(task, files.light), 'damaged')
  setup(['--task', task], /mismatch for light-trail.func/)
  cartridges.light.file = '../bad.func'
  writeFileSync(join(task, 'models.manifest.json'), JSON.stringify({ cartridges }))
  setup(['--task', task], /Invalid model or cartridge filename/)
})

test('prebuilt setup selects the tier, installs offline and checks nested schemas', t => {
  const { root, dir, source, setup, run } = fixture(t)
  copyFileSync(new URL('../dist/schemas.mjs', import.meta.url), join(root, 'dist/schemas.mjs'))
  const file = 'standard-invoice.func'
  copyFileSync(new URL('../../cartridges/' + file, import.meta.url), join(source, file))
  setup(['--cartridge', 'missing'], /Choose booking/)
  setup(['intent', '--cartridge', 'invoice'], /No matching model/)
  setup(['--demo', '--cartridge', 'invoice'], /Choose one/)
  setup(['standard', '--cartridge', 'invoice'])
  run(['verify'])
  const taskPath = join(dir, 'invoice.mobile.json')
  const task = JSON.parse(readFileSync(taskPath))
  assert.deepEqual(task.files, {standard: file})
  assert.ok(task.schema.lineItems)
  task.schema = { wrong: {type: 'string'} }
  writeFileSync(taskPath, JSON.stringify(task))
  run(['verify'], /Mismatched schema/)
})
