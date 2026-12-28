import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { execFileSync, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import vm from 'node:vm'
import { CARTRIDGE_DOMAINS } from '../../site/data/demos.mjs'

const dist = resolve(import.meta.dirname, '../dist')
const models = resolve(process.env.FUNCS_CACHE_DIR || join(dist, '../../release-assets'))
const modelFiles = ['light.base.func', 'ettin.vocab.json', 'intent.base.func', 'minilm6.vocab.txt']
const hasModels = modelFiles.every(name => existsSync(join(models, name)))
const client = readFileSync(join(dist, 'index.js'), 'utf8')

// Drive the same native engine used by Swift and Kotlin through the string-only
// TurboModule contract. The child process owns all model and session state.
function harness(t, { linked = true, missing = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'funcs-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  if (!missing && hasModels) {
    const extra = ['standard.base.func', 'pro.base.func'].filter(f => existsSync(join(models, f)))
    for (const name of [...modelFiles, ...extra, 'booking.func', 'editor.func']) {
      const path = join(models, name)
      symlinkSync(existsSync(path) ? path : join(dist, '../../cartridges', name), join(root, name))
    }
    writeFileSync(join(root, 'shipment.mobile.json'), JSON.stringify({
      schema: CARTRIDGE_DOMAINS.find(item => item.id === 'booking').schema, files: { light: 'booking.func' }
    }))
  }
  let child
  const pending = []
  function request(json) {
    if (!child) {
      child = spawn(join(dist, '../native/target/host/release/examples/runner'), [root], { stdio: ['pipe', 'pipe', 'inherit'] })
      createInterface({ input: child.stdout }).on('line', line => pending.shift().resolve(line))
      child.on('exit', code => {
        for (const call of pending.splice(0)) call.reject(Error('Native engine exited with code ' + code))
      })
      t.after(() => child.stdin.end())
    }
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject })
      child.stdin.write(json + '\n')
    })
  }
  const module = {}
  const require = name => {
    assert.equal(name, 'react-native')
    return { TurboModuleRegistry: { get: key => {
      assert.equal(key, 'FuncsMobile')
      return linked ? { request } : null
    } } }
  }
  vm.runInNewContext(client, { module, require, Uint8Array, ArrayBuffer, WebAssembly: undefined })
  return { ...module.exports, root }
}

const commands = [
  { id: 'duplicate_selection', label: 'Duplicate Selection' },
  { id: 'flatten_image', label: 'Flatten Image', disabled: true },
  { id: 'delete_selection', label: 'Delete Selection' }
]

test('the installed demo runs the documented first calls offline', { skip: !hasModels }, async t => {
  const { root, extract, intent } = harness(t, { missing: true })
  const mirror = join(root, 'mirror')
  mkdirSync(mirror)
  for (const file of modelFiles) copyFileSync(join(models, file), join(mirror, file))
  copyFileSync(join(dist, '../../cartridges/editor.func'), join(mirror, 'editor.func'))
  const cli = join(dist, '../bin/funcs-mobile.mjs')
  execFileSync(process.execPath, [cli, 'setup', '--demo', '--source', mirror, '--out', root])
  execFileSync(process.execPath, [cli, 'verify', root])
  const result = await extract.async('Roasted 320 grams of washed Colombia.', 'coffee.mobile.json')
  assert.equal(result.backend, 'native')
  assert.equal(result.status, 'resolved')
  assert.deepEqual({ ...result.fields }, { origin: 'Colombia', process: 'washed', grams: 320 })
  const editor = { cartridge: 'editor' }
  assert.equal((await intent('Duplicate the selection', commands, editor)).id, 'duplicate_selection')
  assert.equal((await intent('Flatten the image', commands, editor)).status, 'unavailable')
})

test('Hermes entry keeps sync extraction and core independent of native code', async t => {
  assert.doesNotMatch(client, /import\.meta|WebAssembly|node:/)
  const { extract, intent, quantities } = harness(t, { linked: false })
  assert.equal(extract('Paid 250 USD', { cost: { type: 'money', unit: 'USD' } }).fields.cost, 250)
  assert.equal(quantities('45 minutes').items[0].value, 2700)
  await assert.rejects(intent.create(commands), /Rebuild/)
})

test('invalid requests cannot redirect model loading or poison the next request', async t => {
  const { extract, intent, root } = harness(t, { missing: true })
  for (const name of ['../editor.func', 'https://example.com/editor.func', '/editor.func']) {
    await assert.rejects(intent.create(commands, { cartridge: name }), /filename/)
  }
  await assert.rejects(intent.create(commands, { wasmUrl: 'file:///path' }), /Unsupported/)
  await assert.rejects(extract.create({}, { tier: 'intent' }), /Invalid tier/)
  await assert.rejects(intent.create(commands), /Cannot read funcs\/minilm6.vocab.txt.*npx funcs-mobile setup/)
  writeFileSync(join(root, 'minilm6.vocab.txt'), 'corrupt')
  await assert.rejects(intent.create(commands), /verification failed/)
})

test('booking cartridge, UTF-16 spans, swap, learning and disposal', { skip: !hasModels }, async t => {
  const { extract } = harness(t)
  const { schema, presets } = CARTRIDGE_DOMAINS.find(item => item.id === 'booking')
  const text = '📦 ' + presets[0].text
  const ex = await extract.create(schema, { cartridge: 'booking.func' })
  const result = await ex.run(text)
  assert.equal(ex.backend, 'native')
  assert.equal(result.backend, 'native')
  assert.equal(result.fields.orderId, 'ORD-5501')
  assert.equal(result.fields.destination.city, 'Portland')
  const { start, end } = result.spans.orderId
  assert.equal(text.slice(start, end), result.spans.orderId.text)
  await ex.swapCartridge('booking')
  await ex.learn(text, { field: 'specialInstructions', span: 'Leave at dock B' })
  const bytes = await ex.exportMemory()
  await ex.resetMemory()
  await ex.loadMemory(bytes)
  await Promise.all([ex.dispose(), ex.dispose()])
  await assert.rejects(ex.run(text), /disposed/)
  assert.equal((await extract.async(text, 'shipment.mobile.json')).fields.customer, 'Nadia Chen')
  await assert.rejects(extract.create('shipment.mobile.json', { tier: 'pro' }), /No pro/)
  await assert.rejects(extract.create('../shipment.mobile.json'), /filename/)
})

test('editor cartridge, disabled commands, isolated palettes and portable memory', { skip: !hasModels }, async t => {
  const { intent } = harness(t)
  const options = { cartridge: 'editor' }
  const [a, b] = await Promise.all([intent.create(commands, options), intent.create(commands, options)])
  const blocked = await a.run("flatten the image")
  assert.equal(blocked.status, "unavailable")
  assert.equal(blocked.blocked, 1)
  assert.equal(blocked.value, null)
  const phrase = 'nuke this frame'
  await a.learn(phrase, 'delete_selection')
  const memory = await a.exportMemory()
  assert.ok(memory instanceof Uint8Array)
  assert.equal((await a.run(phrase)).learned, true)
  assert.notEqual((await b.run(phrase)).learned, true)
  await Promise.all([a.dispose(), b.dispose()])
  const result = await intent(phrase, commands, { ...options, memory })
  assert.equal(result.id, 'delete_selection')
  assert.equal(result.learned, true)
})

test('trained commands load by task filename, with availability and portable corrections', { skip: !hasModels }, async t => {
  const { root, intent, extract } = harness(t)
  const web = await import('../../src/index.mjs')
  const { prepareIntent, trainIntent } = await import('../../src/train-intent.mjs')
  const { intentExample } = await import('../../src/intent-example.mjs')
  web.configure({ modelDir: models, backend: 'wasm' })
  const task = prepareIntent(intentExample)
  const model = await trainIntent(task, () => {})
  t.after(() => model.dispose())
  const filename = 'calls.mobile.json'
  const file = 'intent-calls.func'
  const save = commands => writeFileSync(join(root, filename), JSON.stringify({ commands, files: { intent: file } }))
  save(task.commands)
  writeFileSync(join(root, file), model.bytes)
  const text = 'Let me see the sidebar'
  assert.equal((await intent(text, task.commands)).status, 'unknown')
  assert.equal((await intent(text, filename)).id, 'chat')
  assert.equal((await intent(text, filename, { disabled: [2] })).status, 'unavailable')
  const palette = await intent.create(filename)
  assert.deepEqual(Array.from(palette.commands, c => c.id), ['mute', 'share', 'chat'])
  for (const { input, output } of task.test) {
    const match = await palette.run(input)
    assert.equal(match.status, output === null ? 'unknown' : 'resolved')
    assert.equal(match.id ?? null, output)
  }
  const phrase = 'open the peanut gallery'
  await palette.learn(phrase, 'chat')
  const memory = await palette.exportMemory()
  await palette.resetMemory()
  assert.ok(!(await palette.run(phrase)).learned)
  await palette.dispose()
  await assert.rejects(palette.run(text), /disposed/)
  const restored = await intent(phrase, filename, { memory })
  assert.equal(restored.id, 'chat')
  assert.equal(restored.learned, true)
  await assert.rejects(intent.create('../' + filename), /filename/)
  await assert.rejects(intent.create(filename, { cartridge: 'editor' }), /already specifies/)
  await assert.rejects(intent.create('shipment.mobile.json'), /intent task/)
  await assert.rejects(extract.create(filename), /extraction task/)
  save(task.commands.slice(1))
  await assert.rejects(intent.create(filename), /command mismatch/)
  save(task.commands)
  copyFileSync(join(root, 'editor.func'), join(root, file))
  await assert.rejects(intent.create(filename), /trained intent/)
})

test('native and WASM agree on the same inputs and exchange learned memory', { skip: !hasModels }, async t => {
  const web = await import('../../src/index.mjs')
  const native = harness(t)
  web.configure({ modelDir: models, backend: 'wasm' })
  const { schema, presets } = CARTRIDGE_DOMAINS.find(item => item.id === 'booking')
  for (const tier of ['light', 'standard', 'pro']) {
    if (!existsSync(join(models, tier + '.base.func'))) continue
    const cart = tier === 'light' ? 'booking.func' : undefined
    const a = await native.extract.create(schema, { tier, cartridge: cart })
    const b = await web.extract.create(schema, {
      tier, cartridge: cart && readFileSync(join(native.root, cart))
    })
    try {
      const text = presets[0].text
      const expected = await b.run(text)
      const actual = await a.run(text)
      assert.equal(actual.status, expected.status, tier)
      assert.deepEqual(JSON.parse(JSON.stringify(actual.fields)), JSON.parse(JSON.stringify(expected.fields)), tier)
    } finally {
      b.dispose()
      await a.dispose()
    }
  }
  const options = { cartridge: 'editor' }
  const a = await native.intent.create(commands, options)
  const b = await web.intent.create(commands, { cartridge: readFileSync(join(native.root, 'editor.func')) })
  try {
    for (const text of ['duplicate the selection', 'flatten the image', 'do not delete the selection']) {
      const expected = await b.run(text)
      const actual = await a.run(text)
      assert.equal(actual.status, expected.status)
      assert.equal(actual.id, expected.id)
    }
    const phrase = 'nuke this frame'
    await a.learn(phrase, 'delete_selection')
    await b.loadMemory(await a.exportMemory())
    assert.equal((await b.run(phrase)).learned, true)
    await a.resetMemory()
    await a.loadMemory(b.exportMemory())
    assert.equal((await a.run(phrase)).learned, true)
  } finally {
    b.dispose()
    await a.dispose()
  }
})

test('the default extractor keeps a hyphenated invoice number', { skip: !hasModels }, async t => {
  const { extract } = harness(t)
  const { schema } = CARTRIDGE_DOMAINS.find(item => item.id === 'invoice')
  const text = 'Invoice INV-2026-104 from Northstar Paper Co. Currency: USD. Subtotal $400.00, tax $32.00, total $432.00. Due 2026-05-15 under Net 30 terms. Status: unpaid.'
  for (const tier of ['light', 'standard', 'pro']) {
    if (!existsSync(join(models, tier + '.base.func'))) continue
    const result = await extract.async(text, schema, { tier })
    assert.equal(result.fields.invoiceNumber, 'INV-2026-104', tier)
  }
})

test('automatic recovery honors the app limit when the invoice cartridge has none', { skip: !hasModels }, async t => {
  const { extract, root } = harness(t)
  const { schema } = CARTRIDGE_DOMAINS.find(item => item.id === 'invoice')
  const bounded = { ...schema, total: { ...schema.total, max: 500 } }
  for (const tier of ['light', 'standard', 'pro']) {
    if (!existsSync(join(models, tier + '.base.func'))) continue
    const cartridge = tier + '-invoice.func'
    copyFileSync(join(dist, '../../cartridges', cartridge), join(root, cartridge))
    const model = await extract.create(bounded, { tier, cartridge })
    try {
      const invoice = amount => 'Invoice INV-2026-104 from Northstar Paper Co. Currency: USD. Total: $' + amount + '.00. Terms: Net 30.'
      const over = await model.run(invoice(600))
      assert.ok(over.fields.total == null, tier + ' returned ' + over.fields.total)
      assert.equal((await model.run(invoice(500))).fields.total, 500, tier)
    } finally {
      await model.dispose()
    }
  }
})

test('offline prebuilt invoice setup matches the JavaScript fields at each tier', {skip: !hasModels}, async t => {
  const {root, extract} = harness(t, {missing:true})
  const web = await import('../../src/index.mjs')
  const mirror = join(root, 'mirror')
  mkdirSync(mirror)
  const tiers = ['light', 'standard', 'pro'].filter(tier => existsSync(join(models, tier + '.base.func')))
  copyFileSync(join(models, 'ettin.vocab.json'), join(mirror, 'ettin.vocab.json'))
  for (const tier of tiers) {
    const file = tier + '-invoice.func'
    copyFileSync(join(dist, '../../cartridges', file), join(mirror, file))
    copyFileSync(join(models, tier + '.base.func'), join(mirror, tier + '.base.func'))
  }
  const cli = join(dist, '../bin/funcs-mobile.mjs')
  execFileSync(process.execPath, [cli, 'setup', ...tiers, '--cartridge', 'invoice', '--source', mirror, '--out', root])
  execFileSync(process.execPath, [cli, 'verify', root])
  const {schema, presets} = CARTRIDGE_DOMAINS.find(d => d.id === 'invoice')
  const text = presets[1].text
  for (const tier of tiers) {
    const result = await extract.async(text, 'invoice.mobile.json', {tier})
    const expected = await web.extract.async(text, schema, {tier, cartridge: readFileSync(join(root, tier + '-invoice.func'))})
    assert.equal(result.fields.invoiceNumber, 'INV-2026-104')
    assert.equal(result.status, expected.status)
    assert.deepEqual(JSON.parse(JSON.stringify(result.fields)), JSON.parse(JSON.stringify(expected.fields)))
  }
})
