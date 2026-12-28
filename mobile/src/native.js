// This module runs only in the bundled QuickJS context on the Rust worker.
// JS handles tokenization and decision rules. Rust owns model and scratch buffers.
import { buildTokenizer, decodeDecision } from '../../src/fnc2.mjs'
import { MANIFEST } from '../../src/models.mjs'

globalThis.TextEncoder = class { encode(text) { return nativeEncode(text) } }
globalThis.TextDecoder = class { decode(bytes) { return nativeDecode(bytes) } }

const tokenizers = new Map()
let intentEngine
function open(tier) {
  const entry = MANIFEST.models[tier]
  const vocab = MANIFEST.vocabs[entry.vocab]
  if (!tokenizers.has(vocab.file)) {
    const text = nativeDecode(nativeRead(vocab.file, vocab.sha256))
    const opts = entry.vocab === 'ettin' ? { tokenizerJson: JSON.parse(text) } : { vocabText: text }
    tokenizers.set(vocab.file, buildTokenizer(opts))
  }
  const tokenizer = tokenizers.get(vocab.file)
  const handle = nativeOpen(entry.file, entry.sha256)
  const kernel = {
    backend: 'native',
    load: bytes => handle.load(bytes),
    embed: (ids, pooling) => handle.embed(Array.from(ids), pooling === 'cls'),
    spans: (ids, types, fields, ...params) =>
      handle.spans(Array.from(ids), Array.from(types || []), Array.from(fields), params)
  }
  return { header: handle.header, tokenizer, calibration: entry.calibration, kernel, handle }
}

function intent() {
  if (intentEngine) return intentEngine
  const { header, tokenizer, kernel, handle } = open('intent')
  const dv = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const maxSeqLen = dv.getUint32(40, true)
  intentEngine = {
    hiddenDim: dv.getUint32(16, true),
    maxSeqLen, tokenizer,
    embed(text, { pooling = 'mean', maxLen = 128 } = {}) {
      return kernel.embed(tokenizer.encodeSingle(text, maxLen, maxSeqLen), pooling)
    },
    rawRun(text, labels, { loopsOverride = 0, haltEps = 0 } = {}) {
      const { ids, optPos } = tokenizer.packMenu(text, labels, maxSeqLen)
      return decodeDecision(handle.decide(Array.from(ids), Array.from(optPos), loopsOverride, haltEps), ids.length)
    }
  }
  return intentEngine
}

globalThis.funcsNative = { open, intent }
