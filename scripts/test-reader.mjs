// End-to-end preview coverage. Requires staged Reader bases. No network access.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { configure, extract } from '../dist/index.mjs'
import { prepareTask } from '../dist/train-task.mjs'
import { targets } from '../dist/reader-fit.mjs'

const tmp = await mkdtemp(join(tmpdir(), 'funcs-reader-'))
const readJSON = async (p) => JSON.parse(await readFile(p, 'utf8'))
const cli = (...args) =>
  execFileSync(process.execPath, ['bin/funcs.mjs', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  })
const assets = resolve('assets')
const tiers = ['light', 'standard', 'pro']
try {
  const source = await readJSON('bin/train/starter.json')
  const dir = join(tmp, 'trained')
  const file = join(tmp, 'walk.json')
  await writeFile(file, JSON.stringify(source))
  const report = JSON.parse(
    cli('train', file, '--architecture', 'reader', '--model-dir', assets, '--tier', 'all', '--out', dir, '--json')
  )
  assert.equal(report.architecture, 'reader')
  assert.deepEqual(report, { out: dir, ...(await readJSON(join(dir, 'report.json'))) })
  assert(!(await readdir(dir)).some((name) => name.endsWith('.mobile.json')))
  assert.match(cli('verify', dir), /Verified 3/)
  const { schema, options } = await import(pathToFileURL(join(dir, 'task.mjs')))
  configure({ modelDir: assets })
  const { input, output } = source.test[0]
  for (const tier of tiers) {
    const path = join(dir, tier + '-walk.func')
    const info = JSON.parse(cli('inspect', path, '--json'))
    assert.equal(info.format, 'reader-head-v1')
    assert.deepEqual(info.fields, Object.keys(schema))
    assert.equal(info.tier, tier)
    assert(info.crcValid)
    const bytes = await readFile(path)
    assert.equal(bytes.length, report.models[tier].bytes)
    assert(!bytes.includes(source.examples[0].input))
    assert.equal(report.models[tier].trained.byField.miles.expected, 2)
    const events = []
    const model = await extract.create(schema, { ...options(tier), onProgress: (event) => events.push(event) })
    assert.equal(events.at(-1).phase, 'ready')
    assert.equal(events.at(-1).percent, 100)
    assert.deepEqual((await model.run(input)).fields, output)
    assert.equal((await model.run('')).status, 'unknown')
    assert.deepEqual((await extract.async(input, schema, { cartridge: bytes })).fields, output)
    const damaged = Uint8Array.from(bytes)
    damaged[1024] ^= 1
    await assert.rejects(model.swapCartridge(damaged), /CRC32/)
    await assert.rejects(model.swapCartridge(bytes.subarray(0, 100)), /length/)
    const other = options(tier === 'light' ? 'pro' : 'light')
    await assert.rejects(model.swapCartridge(other.cartridge), /tier/)
    await assert.rejects(extract.create(schema, { tier: other.tier, cartridge: bytes }), /tier/)
    await assert.rejects(
      extract.create({ ...schema, trail: { type: 'string', description: 'different' } }, options(tier)),
      /schema/
    )
    await assert.rejects(extract.create({ miles: schema.miles, trail: schema.trail }, options(tier)), /schema/)
    await assert.rejects(model.learn(input, {}), /Classic/)
    assert.deepEqual((await model.run(input)).fields, output)
    assert.equal((await model.swapCartridge(bytes)).tier, tier)
    model.dispose()
    await assert.rejects(model.run(input), /disposed/)
  }

  // True, false and no evidence are separate states. No literal anchor required.
  const decision = {
    architecture: 'reader',
    schema: { closed: 'boolean' },
    examples: [
      'Open for visitors',
      'Closed for repairs',
      'Open today',
      'Closed today',
      'Opening hours unknown'
    ].map((input, i) => ({ input, output: i === 4 ? {} : { closed: !!(i % 2) } })),
    test: [{ input: 'Closed until Monday', output: { closed: true } }]
  }
  const task = prepareTask(decision)
  assert.deepEqual(
    task.train.map((r) => targets(r, { off: [] }, ['closed']).states[0]),
    [2, 3, 2, 3, 0]
  )
  assert.throws(() => prepareTask({ ...decision, schema: { closed: 'money' } }), /Classic/)
  assert.throws(() => prepareTask({ ...decision, test: [decision.examples[1]] }), /duplicates/)
  const boolFile = join(tmp, 'status.json')
  await writeFile(boolFile, JSON.stringify(decision))
  assert.equal(JSON.parse(cli('train', boolFile, '--json')).architecture, 'reader')
  const { schema: boolSchema, options: boolOptions } = await import(
    pathToFileURL(join(tmp, 'status.trained/task.mjs'))
  )
  const boolModel = await extract.create(boolSchema, { architecture: 'reader' })
  await boolModel.swapCartridge(boolOptions().cartridge)
  assert.equal((await boolModel.run(decision.examples[0].input)).fields.closed, false)
  assert.equal((await boolModel.run(decision.examples[1].input)).fields.closed, true)
  boolModel.dispose()
  console.log('Reader CLI, verification, inference, mismatch guards and boolean labels passed.')
} finally {
  await rm(tmp, { recursive: true, force: true })
}
