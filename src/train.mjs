// Shared by the CLI and the playground worker. Reuse one frozen model for
// training, held-out evaluation and interactive tests on the exported bytes.
import { resolveModelAssets } from './models.mjs'
import { createWasmExtractEngine, runNeuralExtractionPass, validateExtractInputs } from './extract-neural.mjs'
import { fitAdapter } from './train-adapter.mjs'
import { same, trainingTokens } from './train-task.mjs'

// Count a test value only if it is absent even as a substring of every
// training input. A label that changed roles is still familiar wording.
export const canonical = (s) => s.trim().toLowerCase().replace(/\s+/gu, ' ')

export async function evaluate(run, schema, rows, onPrediction, progress, known) {
  const counts = () => ({
    correct: 0,
    returned: 0,
    expected: 0,
    ...(known ? { unseenCorrect: 0, unseenExpected: 0 } : {})
  })
  const totals = counts()
  const byField = Object.fromEntries(Object.keys(schema).map((key) => [key, counts()]))
  const errors = []
  let done = 0
  for (const { input, output, where } of rows) {
    const { fields } = await run(input)
    progress?.(Math.floor((++done * 100) / rows.length))
    onPrediction?.(where, fields)
    for (const key of Object.keys(schema)) {
      const actual = fields[key]
      const wanted = output[key]
      if (actual == null && wanted == null) continue
      const hit = same(actual, wanted)
      const unseen = known && wanted != null && !known(canonical(wanted))
      for (const count of [totals, byField[key]]) {
        if (actual != null) count.returned++
        if (wanted != null) count.expected++
        if (hit) count.correct++
        if (unseen) {
          count.unseenExpected++
          if (hit) count.unseenCorrect++
        }
      }
      if (!hit)
        errors.push({
          row: where,
          field: key,
          kind: actual == null ? 'missing' : wanted == null ? 'extra' : 'wrong'
        })
    }
  }
  for (const count of [totals, ...Object.values(byField)]) {
    count.precision = count.returned ? count.correct / count.returned : null
    count.recall = count.expected ? count.correct / count.expected : null
    if (known) count.unseenRecall = count.unseenExpected ? count.unseenCorrect / count.unseenExpected : null
  }
  return { ...totals, byField, errors }
}

export async function selectExamples(options, progress) {
  const selector = await import('./compact-select.mjs')
  return selector.selectExamples(options, progress)
}

export async function trainTier(task, tier, progress = () => {}, onPrediction) {
  if (task.architecture === 'intent') {
    const { trainIntent } = await import('./train-intent.mjs')
    return trainIntent(task, progress, onPrediction)
  }
  if (task.architecture === 'compact' || task.architecture === 'reader' || task.architecture === 'hybrid') {
    const { trainReader } = await import('./train-reader.mjs')
    return trainReader(task, tier, progress, onPrediction)
  }
  const { schema, train, test } = task
  const assets = await resolveModelAssets(tier, { onProgress: (e) => progress('loading', e.percent) })
  const engine = await createWasmExtractEngine(assets)
  const run = (text) => {
    validateExtractInputs(text, schema)
    return runNeuralExtractionPass(engine, text, schema)
  }
  try {
    progress('encoding')
    const tokens = trainingTokens(engine, schema, train)
    progress('fitting')
    const bytes = fitAdapter(engine, assets.modelBytes, schema, tokens)
    progress('base')
    const base = await evaluate(run, schema, test)
    engine.loadCartridge(bytes, schema)
    progress('trained')
    const trained = await evaluate(run, schema, test, onPrediction)
    return { bytes, base, trained, run, dispose: engine.destroy }
  } catch (error) {
    engine.destroy()
    throw error
  }
}
