import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { configure, extract } from '@rosswaycaster/funcs'
import * as schemas from '@rosswaycaster/funcs/schemas'
import { MANIFEST, resolveBinaryResource } from '../dist/models.mjs'
import { CARTRIDGE_DOMAINS } from '../site/data/demos.mjs'

const manifest = JSON.parse(readFileSync(new URL('../models.manifest.json', import.meta.url)))
const asset = file => readFileSync(new URL('../cartridges/' + file, import.meta.url))

test('prebuilt catalog matches the distribution manifest', () => {
  assert.deepEqual(MANIFEST.cartridgeMirrors, manifest.cartridgeMirrors)
  for (const [key, entry] of Object.entries(MANIFEST.cartridges)) {
    assert.deepEqual(entry, manifest.cartridges[key])
  }
  for (const domain of CARTRIDGE_DOMAINS) assert.deepEqual(schemas[domain.id], domain.schema)
})

test('named cartridges verify, cache, recover from corruption and honor offline and custom sources', async t => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'funcs-named-'))
  t.after(() => rmSync(cacheDir, {recursive: true, force: true}))
  const requests = []
  let offline = false
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(String(url))
    if (offline) throw Error('offline')
    const bytes = asset(new URL(url).pathname.split('/').pop())
    if (url.includes('broken.invalid')) bytes[bytes.length - 1] ^= 1
    return new Response(bytes)
  })
  configure({cacheDir})
  for (const tier of ['light', 'standard', 'pro', 'intent']) {
    const names = tier === 'intent' ? ['editor', 'commerce'] : ['booking', 'invoice', 'support']
    for (const name of names) {
      const file = manifest.cartridges[tier + '-' + name].file
      const bytes = await resolveBinaryResource(name, {tier})
      assert.deepEqual(Buffer.from(bytes), asset(file))
      const versioned = tier === 'standard' || tier === 'pro'
      assert.equal(requests.at(-1), (versioned ? manifest.cartridgeMirrors : manifest.mirrors)[0] +
        (versioned ? file : name + '.func'))
    }
  }
  offline = true
  const count = requests.length
  const opts = {tier: 'standard'}
  await resolveBinaryResource('invoice', opts)
  assert.equal(requests.length, count)
  writeFileSync(join(cacheDir, 'standard-invoice.func'), 'corrupt')
  await assert.rejects(resolveBinaryResource('invoice', opts), /offline/)
  offline = false
  configure({mirrors: ['https://broken.invalid/']})
  await assert.rejects(resolveBinaryResource('invoice', opts), /SHA|integrity|checksum/i)
  configure({mirrors: ['https://mirror.invalid/']})
  await resolveBinaryResource('invoice', opts)
  assert.equal(requests.at(-1), 'https://mirror.invalid/standard-invoice.func')
  configure({modelBaseUrl: 'https://app.invalid/models/'})
  await resolveBinaryResource('invoice', opts)
  assert.equal(requests.at(-1), 'https://app.invalid/models/standard-invoice.func')
  await assert.rejects(resolveBinaryResource('editor', opts), /incompatible/)
  await assert.rejects(resolveBinaryResource('invoice', {tier:'intent'}), /incompatible/)
  await assert.rejects(resolveBinaryResource('booking', {signal: AbortSignal.abort()}), {name:'AbortError'})
  const bytes = asset('invoice.func')
  assert.deepEqual(Buffer.from(await resolveBinaryResource(bytes)), bytes)
  const file = new URL('../cartridges/invoice.func', import.meta.url)
  for (const source of [file, file.pathname]) assert.deepEqual(Buffer.from(await resolveBinaryResource(source)), bytes)
})

test('named extraction enforces ordered schema while allowing required flags to change', async () => {
  configure({modelDir: 'cartridges', defaultTier: 'pro'})
  await assert.rejects(extract.create(schemas.booking, {cartridge:'invoice'}), /schema mismatch/)
  await assert.rejects(extract.async('Example', schemas.invoice, {cartridge:'editor'}), /incompatible/)
  await assert.rejects(extract.create(schemas.invoice, {tier:'invalid', cartridge:'invoice'}), /incompatible/)
  const schema = structuredClone(schemas.invoice)
  schema.vendor.required = false
  // No model is present in this directory. Reaching the expected model proves
  // that schema validation succeeded and that the configured tier was used.
  await assert.rejects(extract.create(schema, {cartridge:'invoice'}), /pro.base.func|ettin.vocab.json/)
})
