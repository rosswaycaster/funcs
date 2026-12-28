import { evaluate, canonical } from './train.mjs'

// Cache only the training features. The fit routine never receives the test
// inputs or labels. Compare the original head and the serialized replacement.
export async function trainReader({ schema, train, test, architecture }, tier, progress, onPrediction) {
  const { loadReader } = await import('./reader.mjs')
  const compact = architecture === 'compact'
  let reader = await loadReader(schema, tier, progress, undefined, compact)
  const keys = Object.keys(schema)
  let bytes, hybrid, known
  if (compact || architecture === 'hybrid') {
    const inputs = train.map((row) => canonical(row.input))
    known = (value) => inputs.some((text) => text.includes(value))
  }
  if (compact) {
    const { fitCompact } = await import('./compact-fit.mjs')
    bytes = await fitCompact(reader, tier, schema, train, progress)
  } else if (architecture === 'hybrid') {
    const { fitHybrid } = await import('./hybrid-fit.mjs')
    ;({ bytes, hybrid } = fitHybrid({ schema, train }, tier, reader.encode, progress))
  } else {
    const { fitHead, targets } = await import('./reader-fit.mjs')
    const rows = train.map((row, i) => {
      progress('encoding', Math.floor((i * 100) / train.length))
      return targets(row, reader.encode(row.input), keys)
    })
    progress('fitting', 0)
    bytes = await fitHead(reader.engine, tier, schema, rows, progress)
  }
  const run = (input) => {
    if (!reader) throw Error('Extractor disposed')
    return reader.predict(reader.encode(input))
  }
  // Evaluate both heads on the same frozen representations. Bound the cache
  // for long test sets and drop it before interactive inference.
  const cache = new Map()
  let remaining = 64 * 1024 * 1024
  const before = (input) => {
    const encoded = reader.encode(input)
    const { text, pooled, context } = encoded.features
    remaining -= text.byteLength + pooled.byteLength + context.byteLength
    if (encoded.cache) remaining -= encoded.cache.residual.byteLength + encoded.cache.gated.byteLength
    if (remaining >= 0) cache.set(input, encoded)
    return reader.predict(encoded)
  }
  const after = (input) => reader.predict(cache.get(input) ?? reader.encode(input))
  progress('base')
  const base = await evaluate(before, schema, test, null, (p) => progress('base', p), known)
  reader.install(bytes)
  progress('trained')
  const trained = await evaluate(after, schema, test, onPrediction, (p) => progress('trained', p), known)
  cache.clear()
  return {
    bytes,
    base,
    trained,
    ...(hybrid ? { hybrid } : {}),
    run,
    dispose() {
      reader = null
    }
  }
}
