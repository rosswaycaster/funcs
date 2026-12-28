// Offline integration test. Requires staged reader-v1 assets for all three tiers.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { configure, extract } from '../dist/index.mjs'
import { prepareTask } from '../dist/train-task.mjs'
import { trainTier } from '../dist/train.mjs'
import { fitHybrid } from '../dist/hybrid-fit.mjs'
import { parseHead, saveHead } from '../dist/reader-cartridge.mjs'

const cli = (...args) => execFileSync(process.execPath, ['bin/funcs.mjs', ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']
})
const tmp = await mkdtemp(join(tmpdir(), 'funcs-hybrid-'))
const assets = resolve('assets')
configure({ modelDir: assets })
try {
  const file = join(tmp, 'talks.json')
  cli('train', 'init', file, '--architecture', 'hybrid')
  const task = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(task.architecture, 'hybrid')
  assert.throws(() => prepareTask(task, true), /augmentation/)
  assert.throws(() => prepareTask({ ...task, schema: { speaker: 'boolean' } }), /string for Hybrid/)
  assert.throws(() => prepareTask({ ...task, test: [task.examples[0]] }), /duplicates/)
  const over = prepareTask({ ...task, examples: task.examples.map((r) => ({
    ...r, input: r.input + ' word'.repeat(50)
  })) })
  assert.throws(() => fitHybrid(over, 'light', assert.fail), /768 training words/)
  const dir = join(tmp, 'out')
  const report = JSON.parse(cli('train', file, '--model-dir', assets, '--tier', 'all', '--out', dir, '--json'))
  assert.equal(report.trainingRows, 16)
  assert.equal(report.architecture, 'hybrid')
  assert.deepEqual(report, { out: dir, ...JSON.parse(await readFile(join(dir, 'report.json'))) })
  assert(!(await readdir(dir)).some((name) => name.endsWith('.mobile.json')))
  assert.match(cli('verify', dir), /Verified 3/)
  const { schema, options } = await import(pathToFileURL(join(dir, 'task.mjs')))
  const { input, output } = task.test[0]
  await assert.rejects(extract.create(schema, { architecture: 'hybrid' }), /requires a trained/)
  for (const tier of ['light', 'standard', 'pro']) {
    const path = join(dir, tier + '-talks.func')
    const bytes = await readFile(path)
    const info = JSON.parse(cli('inspect', path, '--json'))
    assert.equal(info.format, 'hybrid-v1')
    assert.equal(info.tier, tier)
    assert.deepEqual(info.fields, Object.keys(schema))
    assert(info.usesFrames && info.crcValid && info.trainingRows === 16)
    assert(!bytes.includes(task.examples[0].output.speaker))
    const { base, trained, hybrid, bytes: size } = report.models[tier]
    assert.equal(bytes.length, size)
    assert(hybrid.usesFrames && hybrid.support >= 0.75)
    for (const counts of [base, trained]) {
      assert.equal(counts.unseenExpected, 7)
      assert.equal(counts.byField.room.unseenExpected, 1)
      assert.equal(counts.unseenRecall, counts.unseenCorrect / counts.unseenExpected)
    }
    const model = await extract.create(schema, { ...options(tier), architecture: 'hybrid' })
    assert.deepEqual((await model.run(input)).fields, output)
    assert.deepEqual((await extract.async(input, schema, { cartridge: bytes })).fields, output)
    assert.equal((await model.run('')).status, 'unknown')
    const unicode = 'Zoë 🎤 Lin presents New Worlds (Map Room)'
    const r = await model.run(unicode)
    assert.equal(r.fields.room, 'Map Room')
    for (const [key, s] of Object.entries(r.spans)) {
      assert.equal(unicode.slice(s.start, s.end), r.fields[key])
      assert.equal(s.text, r.fields[key])
    }
    const other = tier === 'pro' ? 'light' : 'pro'
    await assert.rejects(model.swapCartridge(options(other).cartridge), /tier/)
    await assert.rejects(extract.create({ ...schema, room: { type: 'string' } }, options(tier)), /schema/)
    const broken = Uint8Array.from(bytes)
    broken[100] ^= 1
    await assert.rejects(model.swapCartridge(broken), /CRC32/)
    const parsed = parseHead(bytes, schema, tier)
    // A valid checksum is insufficient for installing an invalid program.
    const bad = (patch) => saveHead(tier, schema, parsed.payload, { ...parsed.hybrid, ...patch })
    await assert.rejects(model.swapCartridge(bad({ samples: 0 })), /metadata/)
    await assert.rejects(model.swapCartridge(bad({ frames: {} })), /frame program/)
    await assert.rejects(model.swapCartridge(bad({ recall: {} })), /recovery metadata/)
    new DataView(parsed.payload.buffer, parsed.payload.byteOffset).setFloat32(12, NaN, true)
    await assert.rejects(model.swapCartridge(bad({})), /probe weights/)
    assert.deepEqual((await model.run(input)).fields, output)
    model.dispose()
    await assert.rejects(model.run(input), /disposed/)
  }

  // New evaluation labels, even ones appearing only inside another field,
  // affect the report but must not change the serialized training result.
  const changed = prepareTask({ ...task, test: [{
    input: 'east   HALL presents VEGA', output: { speaker: 'east   HALL', topic: 'VEGA' }
  }] })
  const retrained = await trainTier(changed, 'light')
  assert.equal(retrained.trained.unseenExpected, 0)
  assert.equal(retrained.trained.unseenRecall, null)
  assert(Buffer.from(retrained.bytes).equals(await readFile(join(dir, 'light-talks.func'))))
  retrained.dispose()

  const nested = prepareTask({
    architecture: 'hybrid',
    schema: { full: 'string', first: 'string' },
    examples: ['Ava', 'Kai', 'Sal', 'Mia'].map((first) => ({
      input: 'Guest ' + first + ' Lee.', output: { first, full: first + ' Lee' }
    })),
    test: [{ input: 'No guests.', output: {} }]
  })
  const overlap = await trainTier(nested, 'light')
  const parsed = parseHead(overlap.bytes, nested.schema, 'light')
  assert(parsed.hybrid.punctuation)
  assert.equal(parsed.hybrid.samples, 4)
  assert.equal(overlap.hybrid.usesFrames, false)
  const base = await extract.create(nested.schema, { architecture: 'reader', tier: 'light' })
  assert.equal((await base.swapCartridge(overlap.bytes)).format, 'hybrid-v1')
  assert.deepEqual(await base.run('Guest Joan Lee.'), await overlap.run('Guest Joan Lee.'))
  base.dispose()
  overlap.dispose()
  console.log('Hybrid CLI, all three tiers, portable reloads, validation, overlaps and split isolation passed.')
} finally {
  await rm(tmp, { recursive: true, force: true })
}
