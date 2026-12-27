// Fit a linear span adapter on frozen contextual tokens. No model weights change.
import { dotProduct as dot } from './guard.mjs'
import { flattenSchemaForNeural } from './extract-neural.mjs'
import { crc32 } from './utils.mjs'
import {
  deriveSchemaValidators, DTYPE_F32, DTYPE_U8, FLAG_SPAN_HEAD, FLAG_SPAN_ADAPTER,
  FLAG_FIELD_BANK, FLAG_COMPACT_DESC, FLAG_BOUNDARY_DELTA, FLAG_JS_VALIDATORS,
  PLTC_V2_MAX_BYTES
} from './pltc-v2.mjs'

function addScaled(dst, src, scale) {
  for (let i = 0; i < dst.length; i++) dst[i] += src[i] * scale
}

// Dual coordinate descent for an L2-regularized linear hinge-loss classifier.
// Center once and fold the translation and constant feature back into each bias.
function boundaryTrainer(tokens) {
  const mean = new Float64Array(tokens[0].x.length)
  for (const { x } of tokens) addScaled(mean, x, 1 / tokens.length)
  const inputs = tokens.map(({ x }) => {
    const v = Float64Array.from(x)
    addScaled(v, mean, -1)
    return v
  })
  const norms = inputs.map(x => dot(x, x))
  const scale = norms.reduce((a, b) => a + b, 0) / norms.length
  if (!(scale > 0)) throw Error('Need more varied training text')
  return (side, field) => {
    const y = tokens.map(t => (field === undefined ? t[side].length : t[side].includes(field)) ? 1 : -1)
    const w = new Float64Array(mean.length)
    const alpha = new Float64Array(tokens.length)
    let bias = 0
    for (let pass = 0; pass < 80; pass++) {
      let change = 0
      for (let i = 0; i < tokens.length; i++) {
        const err = 1 - y[i] * (dot(w, inputs[i]) + bias)
        const next = Math.min((y[i] > 0 ? 20 : 5) / scale, Math.max(0, alpha[i] + err / (scale + norms[i])))
        const delta = y[i] * (next - alpha[i])
        if (!delta) continue
        addScaled(w, inputs[i], delta)
        bias += delta * scale
        alpha[i] = next
        change = Math.max(change, Math.abs(delta) * scale)
      }
      if (change < 1e-4) break
    }
    return { w, bias: bias - dot(w, mean) }
  }
}

// Place each learned field on its own axis, perpendicular to the frozen
// assertion/negation/retraction/uncertainty head so its logits stay intact.
function fieldAxes(model, h, count) {
  const view = new DataView(model.buffer, model.byteOffset, model.byteLength)
  const tensors = view.getUint32(48, true)
  const basis = []
  function extend(v) {
    for (const b of basis) addScaled(v, b, -dot(b, v))
    const norm = Math.sqrt(dot(v, v))
    if (norm < 1e-6) return false
    basis.push(v.map(n => n / norm))
    return true
  }
  for (let i = 0; i < tensors; i++) {
    const off = 128 + 32 * i
    if (view.getUint16(off, true) !== 70) continue
    const data = view.getUint32(off + 16, true)
    for (let r = 0; r < 4; r++) {
      extend(Float64Array.from({ length: h }, (_, j) => view.getFloat32(data + 4 * (r * h + j), true)))
    }
  }
  if (!basis.length) throw Error('Unsupported extraction model')
  const axes = []
  for (let j = 0; j < h && axes.length < count; j++) {
    const v = new Float64Array(h)
    v[j] = 1
    if (extend(v)) axes.push(basis.at(-1))
  }
  if (axes.length !== count) throw Error('Too many fields for model')
  return axes
}

export function fitAdapter(engine, model, schema, tokens) {
  const { hiddenDim: d, headHidden: h } = engine
  const fields = Object.keys(schema)
  const n = fields.length
  const fit = boundaryTrainer(tokens)
  const axes = fieldAxes(model, h, n)
  const a = new Float32Array(n * 3 * d)
  const b = new Float32Array(h * n)
  const q = new Float32Array(n * h)
  const biases = new Float32Array(n)
  // The runtime sums both boundary scores and the field bias. The reciprocal
  // gains keep the pre-existing span residual small in the field readout.
  const gain = 32
  for (let f = 0; f < n; f++) {
    const start = fit('starts', f)
    const end = fit('ends', f)
    a.set(start.w, f * 3 * d)
    a.set(end.w, f * 3 * d + d)
    biases[f] = start.bias + end.bias
    for (let j = 0; j < h; j++) {
      b[j * n + f] = axes[f][j] * gain
      q[f * h + j] = axes[f][j] * Math.sqrt(h) / gain
    }
  }
  const start = fit('starts')
  const end = fit('ends')
  const validators = deriveSchemaValidators(schema)
  validators.prompts = flattenSchemaForNeural(schema).map(f => f.promptText)
  const metadata = new TextEncoder().encode(JSON.stringify(validators))
  return encode(d, h, n, [
    ['span_a', 3, n, a], ['span_b', 4, h, b], ['Q_f', 5, n, q],
    ['field_thresh', 6, 1, Array(n).fill(0.5)], ['field_none_bias', 7, 1, biases],
    ['start_delta_w', 9, 1, start.w.map(x => 4 * x)], ['start_delta_b', 10, 1, [4 * start.bias]],
    ['end_delta_w', 11, 1, end.w.map(x => 4 * x)], ['end_delta_b', 12, 1, [4 * end.bias]],
    ['pres_field_bias', 20, 1, Array(n).fill(5)], ['js_validators', 21, 1, metadata]
  ])
}

// Existing v2 tensor directory, aligned payloads and CRC. No training records.
function encode(d, h, n, tensors) {
  const flags = FLAG_SPAN_HEAD | FLAG_SPAN_ADAPTER | FLAG_FIELD_BANK |
    FLAG_COMPACT_DESC | FLAG_BOUNDARY_DELTA | FLAG_JS_VALIDATORS
  const headerSize = 64 + 32 * tensors.length
  const size = tensors.reduce((offset, [, , , values]) => {
    const length = values.length * (values instanceof Uint8Array ? 1 : 4)
    return offset + Math.ceil(length / 16) * 16
  }, headerSize)
  if (size > PLTC_V2_MAX_BYTES) throw Error('Cartridge too large. Split your schema into smaller tasks.')
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)
  const utf8 = new TextEncoder()
  bytes.set(utf8.encode('PLTC'))
  const words = [2, flags, d, h, n, n, tensors.length]
  words.forEach((value, i) => view.setUint32(4 + i * 4, value, true))
  view.setFloat32(36, 0.25, true) // score temperature
  view.setFloat32(40, -0.25, true) // minimum joint boundary margin
  view.setFloat32(44, 0.35, true)
  view.setUint32(48, 24, true)
  view.setUint32(52, 36, true)
  view.setUint32(56, 224, true)
  let offset = headerSize
  tensors.forEach(([name, tag, rows, values], i) => {
    const raw = values instanceof Uint8Array
    const pos = 64 + 32 * i
    bytes.set(utf8.encode(name), pos)
    view.setUint16(pos + 16, tag, true)
    view.setUint16(pos + 18, raw ? DTYPE_U8 : DTYPE_F32, true)
    view.setUint32(pos + 20, rows, true)
    view.setUint32(pos + 24, values.length / rows, true)
    view.setUint32(pos + 28, offset, true)
    if (raw) bytes.set(values, offset)
    else values.forEach((v, j) => view.setFloat32(offset + j * 4, v, true))
    offset += Math.ceil(values.length * (raw ? 1 : 4) / 16) * 16
  })
  view.setUint32(32, crc32(bytes.subarray(64)), true)
  return bytes
}
