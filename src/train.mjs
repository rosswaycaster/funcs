// Shared by the CLI and the playground worker. Reuse one frozen model for
// training, held-out evaluation and interactive tests on the exported bytes.
import { resolveModelAssets } from './models.mjs'
import { createWasmExtractEngine, runNeuralExtractionPass, validateExtractInputs } from './extract-neural.mjs'
import { fitAdapter } from './train-adapter.mjs'
import { same, trainingTokens } from './train-task.mjs'

async function evaluate(run, schema, rows, onPrediction) {
  let correct = 0, returned = 0, expected = 0
  const errors = []
  for (const { input, output, where } of rows) {
    const { fields } = await run(input)
    onPrediction?.(where, fields)
    for (const key of Object.keys(schema)) {
      const actual = fields[key]
      const wanted = output[key]
      if (actual != null) returned++
      if (wanted != null) expected++
      if (actual == null && wanted == null) continue
      if (same(actual, wanted)) correct++
      else errors.push({ row: where, field: key, kind: actual == null ? 'missing' : wanted == null ? 'extra' : 'wrong' })
    }
  }
  return { correct, returned, expected, precision: returned ? correct / returned : null,
    recall: expected ? correct / expected : null, errors }
}

export async function trainTier(task, tier, progress = () => {}, onPrediction) {
  const { schema, train, test } = task
  const assets = await resolveModelAssets(tier, { onProgress: e => progress('loading', e.percent) })
  const engine = await createWasmExtractEngine(assets)
  const run = text => {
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
