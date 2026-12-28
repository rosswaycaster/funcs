// Offline tests for the portable Compact update. Requires npm run stage:compact.
import assert from 'node:assert/strict'
import { adapted } from '../src/compact.mjs'
import { edgeGradient } from '../src/compact-fit.mjs'
import { ADAPTER_SIZE, parseHead, saveHead } from '../src/reader-cartridge.mjs'
import { loadReader } from '../src/reader.mjs'

const F = Float32Array
let seed = 117
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2 ** 31 - 1
}
const vector = (length, scale) => F.from({ length }, () => random() * scale)
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0)
function close(actual, expected, tol, label) {
  assert(
    Math.abs(actual - expected) < tol * Math.max(1, Math.abs(expected)),
    `${label}: ${actual} vs ${expected}`
  )
}

// Independent scalar objective for the edge gradient, including the logits
// shared across fields. Exercise absent labels, one-token spans and overlaps.
function loss(logits, bounds, n) {
  let numerator = 0,
    denominator = 0,
    contrast = 0,
    count = 0
  for (const [f, span] of bounds.entries()) {
    for (let channel = 0; channel < 3; channel++) {
      const scores = []
      for (let i = 0; i < n; i++) {
        const index = (3 * i + channel) * (bounds.length + 1)
        const v = logits[index + 1 + f] - logits[index]
        const y = span && (channel ? i === span[channel - 1] : i >= span[0] && i <= span[1])
        const weight = y ? 12 : 1
        numerator += weight * Math.log1p(Math.exp(y ? -v : v))
        denominator += weight
        if (span && channel) scores.push(0.65 * v + (Math.abs(i - span[channel - 1]) === 1 ? 1.2 : 0))
      }
      if (scores.length) {
        contrast += Math.log(scores.reduce((s, x) => s + Math.exp(x), 0)) - scores[span[channel - 1]]
        count++
      }
    }
  }
  return numerator / denominator + (count ? (0.42 * contrast) / count : 0)
}

for (const bounds of [
  [[0, 2], null, [2, 2]],
  [null, null]
]) {
  const n = 4
  const logits = vector(n * 3 * (bounds.length + 1), 2)
  const grad = logits.slice()
  edgeGradient(bounds, grad, n, bounds.length)
  const point = Float64Array.from(logits)
  const step = 1e-4
  for (const [i, v] of logits.entries()) {
    point[i] = v + step
    const plus = loss(point, bounds, n)
    point[i] = v - step
    const minus = loss(point, bounds, n)
    point[i] = v
    close(grad[i], (plus - minus) / (2 * step), 1e-7, 'edge gradient ' + i)
  }
}

// Check both factors of the rank-six update independently. Separate gradients
// for text and pooled fields catch errors in region indexing or mean pooling.
function checkUpdate(encoded, weights) {
  for (const key of ['text', 'pooled']) {
    const target = vector(encoded.features[key].length, 1)
    const grad = new F(ADAPTER_SIZE)
    const run = adapted(encoded, weights, grad)
    const inactive = new F(key === 'text' ? encoded.features.pooled.length : encoded.features.text.length)
    if (key === 'text') run.backward(target, inactive)
    else run.backward(inactive, target)
    for (const first of [true, false]) {
      const direction = vector(ADAPTER_SIZE, 1).map((x, i) => (i < 768 * 6 === first ? x : 0))
      const score = (step) => {
        const at = weights.map((w, i) => w + step * direction[i])
        return dot(adapted(encoded, at).features[key], target)
      }
      const step = 0.001
      const numeric = (score(step) - score(-step)) / (2 * step)
      close(dot(grad, direction), numeric, 0.003, key + (first ? ' A' : ' B'))
    }
  }
}

const schema = {
  vesselName: { type: 'string', description: 'name of the vessel' },
  port: { type: 'string' }
}
const meta = { samples: 16, rank: 6 }
for (const tier of ['light', 'standard', 'pro']) {
  const reader = await loadReader(schema, tier, null, null, true)
  const encoded = reader.encode('The North Star is leaving Lisbon tomorrow.')
  const zero = new F(ADAPTER_SIZE)
  const weights = vector(ADAPTER_SIZE, 0.06)
  assert.deepEqual(adapted(encoded, zero).features, encoded.features)
  checkUpdate(encoded, weights)

  const base = reader.engine.head.slice()
  function serialize(update, model = tier, metadata = meta, head = base) {
    const payload = new Uint8Array(base.length + update.byteLength)
    payload.set(head)
    payload.set(new Uint8Array(update.buffer), base.length)
    return saveHead(model, schema, payload, undefined, metadata)
  }
  const predict = () => reader.predict(encoded, { confidenceThreshold: 0 })
  const original = predict()
  const bytes = serialize(weights)
  assert.equal(reader.install(bytes).format, 'compact-v1')
  const live = predict()
  assert.notDeepEqual(live.spans, original.spans)
  assert.deepEqual(parseHead(bytes, schema, tier).compact, meta)
  const damaged = bytes.slice()
  damaged[damaged.length - 5] ^= 1
  const invalidHead = base.slice()
  new DataView(invalidHead.buffer).setFloat32(0, NaN, true)
  const otherHead = base.slice()
  otherHead[otherHead.length - 4] ^= 1
  const invalid = zero.slice()
  invalid[0] = NaN
  for (const [bad, error] of [
    [damaged, /CRC32/],
    [bytes.subarray(0, 100), /length/],
    [serialize(zero, tier === 'light' ? 'standard' : 'light'), /tier/],
    [serialize(zero, tier, { ...meta, rank: 7 }), /metadata/],
    [serialize(zero, tier, meta, invalidHead), /Invalid reader weights/],
    [serialize(invalid, tier, meta, otherHead), /Invalid Compact adapter/],
    [saveHead(tier, schema, base), /different encoder/]
  ]) {
    assert.throws(() => reader.install(bad), error)
    assert.deepEqual(reader.engine.head, base)
    assert.deepEqual(predict(), live)
  }
  reader.install(serialize(zero))
  assert.deepEqual(predict(), original)
  console.log('Compact ' + tier + ' update, gradients and swaps passed')
}
