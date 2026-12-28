import { compactModels } from './compact-manifest.mjs'
import { adapted, decodeCompact } from './compact.mjs'
import { fieldLayout, parseHead, isCompact } from './reader-cartridge.mjs'
import { openHybrid } from './hybrid.mjs'
import { readers } from './reader-manifest.mjs'
import { loadAssetBytes, sha256Hex } from './utils.mjs'
import { getConfig, resolveBinaryResource } from './models.mjs'
import { ByteLevelBPETokenizer } from './fnc2.mjs'
import { createReaderEngine } from './reader-engine.mjs'
import { options, pack, select } from './reader-decode.mjs'
import { validateExtractInputs } from './extract-neural.mjs'

// The npm build gets these two kernels from the same staged assets as the
// Reader weights. Authenticate external bytes before instantiating either one.
export async function readerKernel(file, signal) {
  if (!import.meta.funcsCompact)
    return loadAssetBytes(new URL('../assets/' + file, import.meta.url), { signal })
  const bytes = await loadAssetBytes(resource(null, file), { signal })
  const expected =
    file === 'reader.wasm'
      ? '22a3bba7e30539a10e68d00c187657ccc12de620f0e7179eb44bf9e7631f0b75'
      : '3d962dc9353bb9cb5062c361ecd5b9a20be1157de0092dcb4497c6c380ef79f9'
  if ((await sha256Hex(bytes)) !== expected) throw Error('Reader checksum mismatch: ' + file)
  return bytes
}

function resource(tier, file, family) {
  const { modelDir, modelBaseUrl } = getConfig()
  const relative = !tier ? file : family + '/' + tier + '/' + file
  const base = modelDir || modelBaseUrl
  return base
    ? String(base).replace(/\/?$/, '/') + relative
    : new URL('../assets/' + relative, import.meta.url)
}

export async function loadReader(schema, tier, progress, signal, compact = false) {
  const models = compact ? compactModels : readers
  const family = compact ? 'compact-v1' : 'reader-v1'
  const total = compact ? 2 : 3
  fieldLayout(schema)
  if (!Object.hasOwn(readers, tier)) throw Error('Unknown reader tier: ' + tier)
  let loaded = 0
  async function fetchPart(file) {
    const path = resource(tier, file, family)
    let bytes
    try {
      bytes = await loadAssetBytes(path, { signal })
    } catch (err) {
      if (err.name === 'AbortError') throw err
      throw Error(
        'Reader files unavailable at ' +
          path +
          '. Stage ' +
          family +
          ' with npm run stage:' +
          (compact ? 'compact' : 'readers') +
          ' or configure the model directory.',
        { cause: err }
      )
    }
    if ((await sha256Hex(bytes)) !== models[tier][file]) throw Error('Reader checksum mismatch: ' + file)
    loaded++
    progress?.('loading', Math.round((loaded * 100) / total), file, loaded)
    return bytes
  }
  const [model, vocab, calibration, wasm] = await Promise.all([
    fetchPart('model.bin'),
    fetchPart('tokenizer.json'),
    compact ? null : fetchPart('calibration.json'),
    readerKernel('reader.wasm', signal)
  ])
  const decode = (bytes) => JSON.parse(new TextDecoder().decode(bytes))
  const tokenizer = new ByteLevelBPETokenizer(decode(vocab))
  const config = compact ? null : decode(calibration)
  const engine = await createReaderEngine(model, wasm)
  let trained = false
  let adapter = null
  let hybrid = null
  function encode(text) {
    validateExtractInputs(text, schema)
    const { args, off } = pack(tokenizer, { schema, text })
    const cache = compact ? {} : undefined
    return { text, off, features: engine.encode(...args, cache), cache }
  }
  function decodeHead({ text, off, features }, opts) {
    const out = engine.predict(features)
    const props = options({ text, schema }, off, out, trained)
    return select(config, out.context, text, props, opts.confidenceThreshold)
  }
  function predict(encoded, opts = {}) {
    const { fields, spans, scores } = compact
      ? decodeCompact(
          schema,
          encoded,
          engine.predict(adapter ? adapted(encoded, adapter).features : encoded.features),
          opts
        )
      : (hybrid ?? decodeHead)(encoded, opts)
    const issues = []
    for (const [key, spec] of Object.entries(schema)) {
      if (spec.required && !Object.hasOwn(fields, key))
        issues.push({ code: 'MISSING_REQUIRED', field: key, reason: 'Missing ' + key })
    }
    const status = !scores.length
      ? 'unknown'
      : issues.length
        ? 'partial'
        : Math.min(...scores) < opts.escalateBelow
          ? 'escalate'
          : 'resolved'
    return {
      fields,
      spans,
      status,
      backend: 'wasm',
      route: status === 'resolved' ? 'act' : status === 'escalate' ? 'escalate' : 'clarify',
      issues,
      candidates: [],
      blocked: null,
      question: issues.length ? 'Provide the missing fields.' : null
    }
  }
  function install(bytes) {
    const parsed = parseHead(bytes, schema, tier)
    if (compact !== !!parsed.compact)
      throw Error('Cartridge uses a different encoder. Create a new extractor.')
    const { info, payload } = parsed
    if (parsed.hybrid) {
      // Validate all components before replacing a working extractor.
      hybrid = openHybrid(schema, parsed)
      return info
    }
    if (!compact && payload.length !== engine.head.length) throw Error('Wrong reader head length')
    // Validate floats and quantization scales before mutating this instance.
    const aligned = Uint8Array.from(payload)
    for (const { offset, shape, tiled } of engine.layout) {
      const n = tiled ? shape[0] : shape.reduce((a, b) => a * b, 1)
      const values = new Float32Array(aligned.buffer, offset, n)
      if (values.some((x) => !Number.isFinite(x) || Math.abs(x) > 1e4 || (tiled && x <= 0)))
        throw Error('Invalid reader weights')
    }
    if (compact) {
      const next = new Float32Array(aligned.buffer, engine.head.length)
      if (next.some((x) => !Number.isFinite(x) || Math.abs(x) > 1)) throw Error('Invalid Compact adapter')
      adapter = next
    }
    engine.head.set(aligned.subarray(0, engine.head.length))
    hybrid = null
    trained = true
    return info
  }
  return { engine, encode, predict, install }
}

export async function createReader(schema, opts, bytes) {
  if (opts.memory || opts.backend === 'webgpu') throw Error('Reader supports WASM without learn memory.')
  const tier = bytes ? parseHead(bytes, schema, opts.tier).info.tier : (opts.tier ?? getConfig().defaultTier)
  schema = structuredClone(schema)
  const compact = !!isCompact(bytes)
  const total = compact ? 2 : 3
  let reader = await loadReader(
    schema,
    tier,
    (_, percent, file, loaded) => {
      opts.onProgress?.({ file, loaded, total, percent, phase: 'verifying' })
    },
    opts.signal,
    compact
  )
  if (bytes) reader.install(bytes)
  opts.onProgress?.({ phase: 'ready', loaded: total, total, percent: 100 })
  function active() {
    if (!reader) throw Error('Extractor disposed')
    return reader
  }
  function unsupported() {
    throw Error(
      'Learn memory needs a Classic extractor. Retrain this reader cartridge with labeled examples.'
    )
  }
  return {
    backend: 'wasm',
    hiddenDim: 1024,
    async run(text, overrides = {}) {
      const r = active()
      validateExtractInputs(text, schema)
      if (!text.trim())
        return {
          status: 'unknown',
          route: 'clarify',
          backend: 'wasm',
          fields: {},
          spans: {},
          issues: [{ code: 'EMPTY_INPUT', reason: 'Empty input' }],
          candidates: [],
          blocked: null,
          question: 'Provide text.'
        }
      return r.predict(r.encode(text), { ...opts, ...overrides })
    },
    async swapCartridge(source) {
      active()
      const data = await resolveBinaryResource(source, { signal: opts.signal })
      return active().install(data)
    },
    async learn() {
      unsupported()
    },
    async loadMemory() {
      unsupported()
    },
    exportMemory: unsupported,
    resetMemory: unsupported,
    dispose() {
      reader = null
    }
  }
}
