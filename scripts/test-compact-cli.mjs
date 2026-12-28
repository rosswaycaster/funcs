// Offline CLI integration. Requires all three staged compact-v1 tiers.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { configure, extract } from '../dist/index.mjs'
import { compactSchema, prepareTask } from '../dist/train-task.mjs'

const cwd = await realpath(await mkdtemp(join(tmpdir(), 'funcs-compact-')))
const assets = resolve('assets')
const tiers = ['light', 'standard', 'pro']
const load = async file => JSON.parse(await readFile(join(cwd, file), 'utf8'))
const save = (file, data) => writeFile(join(cwd, file), JSON.stringify(data))
function cli(...args) {
  const [error] = args[0] instanceof RegExp ? args.splice(0, 1) : []
  const r = spawnSync(process.execPath, [resolve('bin/funcs.mjs'), ...args], { encoding: 'utf8', cwd })
  if (r.error) throw r.error
  if (error) {
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, error)
  } else assert.equal(r.status, 0, r.stderr)
  return args.includes('--json') && !error ? JSON.parse(r.stdout) : r.stdout
}

try {
  cli('train', 'init', 'talks.json', '--architecture', 'compact')
  const task = await load('talks.json')
  assert.equal(task.architecture, 'compact')
  assert.equal(prepareTask({ ...task, test: undefined }).train.length, 16)
  assert.equal(prepareTask({ ...task, test: [] }).test.length, 0)
  assert.throws(() => prepareTask(task, true), /augmentation/)
  assert.throws(() => compactSchema({ field: 'number' }), /string for Compact/)
  assert.throws(() => compactSchema(Object.fromEntries(Array.from({ length: 9 }, (_, i) => ['f' + i, 'string']))), /1–8/)
  assert.throws(() => prepareTask({ ...task, test: [task.examples[0]] }), /duplicates/)
  const { schema, examples, test } = task
  const inputs = examples.map(r => r.input)
  await save('pool.json', { schema, inputs, test })
  cli(/one tier/, 'train', 'select', 'pool.json', '--tier', 'all')
  cli(/at least 32/, 'train', 'select', 'pool.json', '--count', '32')
  await save('overlap.json', { schema, inputs, test: [{ input: inputs[0].toUpperCase(), output: {} }] })
  cli(/duplicates a selection input/, 'train', 'select', 'overlap.json')
  const picked = cli('train', 'select', 'pool.json', '--model-dir', assets, '--json')
  assert.equal(picked.out, join(cwd, 'pool.selected.json'))
  assert.equal(picked.selectedRows, 16)
  const draft = await load('pool.selected.json')
  assert.equal(draft.architecture, 'compact')
  assert.deepEqual(draft.test, test)
  assert.deepEqual(draft.schema, schema)
  assert.deepEqual(draft.examples.map(r => r.input).sort(), inputs.toSorted())
  assert(draft.examples.every(r => r.output === null))
  cli(/already exists/, 'train', 'select', 'pool.json')
  cli(/review/, 'train', 'pool.selected.json')
  const output = new Map(examples.map(r => [r.input, r.output]))
  for (const row of draft.examples) row.output = output.get(row.input)
  await save('reviewed.json', draft)

  const more = Array.from({ length: 20 }, (_, i) => 'Talk number ' + i + ' begins now')
  await save('larger.json', { schema, inputs: inputs.concat(more) })
  for (const [tier, args, count] of [['standard', [], 16], ['pro', ['--count', '32'], 32]]) {
    const file = tier + '.json'
    cli('train', 'select', 'larger.json', '--tier', tier, '--out', file, '--model-dir', assets, ...args)
    const choice = await load(file)
    assert.equal(new Set(choice.examples.map(r => r.input)).size, count)
    assert.deepEqual(choice.test, [])
  }

  const report = cli('train', 'reviewed.json', '--model-dir', assets, '--tier', 'all', '--json')
  assert.deepEqual(report, { out: join(cwd, 'reviewed.trained'), ...await load('reviewed.trained/report.json') })
  assert.equal(report.split, 'explicit')
  assert.equal(report.trainingRows, 16)
  assert.equal(report.testRows, test.length)
  assert.match(cli('verify', report.out), /Verified 3/)
  configure({ modelDir: assets })
  const generated = await import(pathToFileURL(join(report.out, 'task.mjs')))
  for (const tier of tiers) {
    const info = cli('inspect', join(report.out, tier + '-reviewed.func'), '--json')
    assert.equal(info.format, 'compact-v1')
    assert.equal(info.tier, tier)
    assert.equal(info.trainingRows, 16)
    assert(info.crcValid)
    assert.equal(report.models[tier].trained.unseenExpected, 7)
    const model = await extract.create(generated.schema, generated.options(tier))
    let returned = 0
    for (const row of test) returned += Object.keys((await model.run(row.input)).fields).length
    assert(returned > 0)
    assert.equal(returned, report.models[tier].trained.returned)
    model.dispose()
  }

  await save('no-test.json', { ...task, test: undefined })
  const plain = cli('train', 'no-test.json', '--model-dir', assets, '--json')
  assert.equal(plain.trainingRows, 16)
  assert.equal(plain.testRows, 0)
  assert.equal(plain.split, 'none')
  assert.equal(plain.models.light.trained.recall, null)
  console.log('Compact CLI selection, draft review, three-tier training, verification and inference passed.')
} finally {
  await rm(cwd, { recursive: true, force: true })
}
