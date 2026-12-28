// Refit the example menus from scratch and exercise the public entry point.
// Only examples enter the fit. These are regression fixtures for the guards.
import { strict as assert } from 'node:assert'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { configure, intent } from '@rosswaycaster/funcs'
import { prepareIntent } from '../dist/train-intent.mjs'
import { trainTier } from '../dist/train.mjs'

const modelDir = [process.env.FUNCS_CACHE_DIR, 'site/funcs', 'release-assets'].find(dir =>
  dir && ['intent.base.func', 'minilm6.vocab.txt'].every(file => existsSync(join(dir, file))))
if (modelDir) configure({ modelDir: resolve(modelDir) })

// Collected separately after fitting and rule development. Use the same
// cartridge for both panels and independently check the metric denominators.
const holdout = JSON.parse(readFileSync(new URL('./fixtures/intent-holdout.json', import.meta.url)))
const canonical = text => text.toLowerCase().replace(/[^a-z0-9]/g, '')
for (const name of ['call', 'editor', 'mail']) {
  const path = new URL('../examples/training/intent/' + name + '.json', import.meta.url)
  const task = prepareIntent(JSON.parse(readFileSync(path)))
  const model = await trainTier(task, 'intent')
  const { base, trained, bytes } = model
  model.dispose()
  const pct = x => (x * 100).toFixed(1) + '%'
  console.log(name, pct(trained.precision), 'precision,', pct(trained.recall), 'recall,',
    trained.falseMatches + '/' + trained.unsupported, 'false matches')
  assert.ok(trained.precision > .9 && trained.recall > .8)
  assert.ok(trained.recall > base.recall && trained.precision > base.precision)
  assert.equal(trained.returned, trained.correct + trained.falseMatches, 'Incorrect supported command')
  assert.ok(trained.unsupported >= 60 && trained.falseMatches <= { call:2, editor:3, mail:1 }[name])

  const commands = task.commands.toReversed()
  const palette = await intent.create(commands, { cartridge: bytes })
  try {
    for (const [i, { id, label }] of commands.entries()) {
      assert.equal((await palette.run(label)).id, id)
      assert.equal((await palette.run(label, { disabled: [i] })).blocked, i)
    }
    for (const { input, output } of task.train) {
      if (output === null) assert.equal((await palette.run(input)).status, 'unknown')
    }

    const seen = new Set([...task.train, ...task.test].map(row => canonical(row.input)))
    for (const { label } of commands) seen.add(canonical(label))
    let correct = 0, returned = 0, expected = 0, unsupported = 0, falseMatches = 0
    for (const { input, output } of holdout[name]) {
      assert.ok(!seen.has(canonical(input)), 'Duplicate input in holdout')
      seen.add(canonical(input))
      assert.ok(output === null || commands.some(c => c.id === output))
      if (output === null) unsupported++
      else expected++
      const match = await palette.run(input)
      if (match.status !== 'resolved') continue
      returned++
      if (output === null) falseMatches++
      else if (output === match.id) correct++
    }
    console.log(name, 'second panel', pct(correct/returned), 'precision,', pct(correct/expected), 'recall,',
      falseMatches + '/' + unsupported, 'false matches')
    assert.ok(correct/returned > .9 && correct/expected > .8)
    assert.equal(correct + falseMatches, returned, 'Incorrect supported command on second panel')
    assert.ok(unsupported >= 30 && falseMatches <= { call:1, editor:3, mail:5 }[name])
  } finally {
    palette.dispose()
  }
}
