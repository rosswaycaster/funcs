// Compact uses the linked four-bit encoder. The only trainable projection inside
// its transformer is the last 512 x 768 MLP output, updated by B @ A at rank six.
const F = Float32Array
const D = 512,
  H = 768,
  R = 6
const SPLIT = H * R

function normalize(y, scale) {
  let mean = 0,
    variance = 0
  for (const v of y) mean += v / D
  for (const v of y) variance += (v - mean) ** 2 / D
  const inv = 1 / Math.sqrt(variance + 1e-5)
  for (let j = 0; j < D; j++) y[j] = (y[j] - mean) * inv * (scale ? scale[j] : 1)
  return inv
}

function reverse(d, y, inv, scale) {
  let mean = 0,
    proj = 0
  for (let j = 0; j < D; j++) {
    mean += (d[j] * (scale ? scale[j] : 1)) / D
    proj += (d[j] * y[j]) / D
  }
  for (let j = 0; j < D; j++) {
    const w = scale ? scale[j] : 1
    d[j] = inv * (d[j] * w - mean - proj * (w ? y[j] / w : 0))
  }
}

// Replaying this one projection also lets the browser train on cached states.
// The midpoint features, all earlier layers and the embedding table stay fixed.
export function adapted({ features, cache }, weights, gradient) {
  const { gated, residual, scale, start, regions } = cache
  const text = features.text.slice(),
    pooled = features.pooled.slice()
  const tape = []
  function token(i, target, offset, divisor) {
    const z = new F(R)
    for (let r = 0; r < R; ++r) {
      let sum = 0
      for (let j = 0; j < H; j++) sum += weights[r * H + j] * gated[i * H + j]
      z[r] = sum
    }
    const h = residual.slice(i * D, (i + 1) * D)
    for (let j = 0; j < D; j++) {
      let sum = 0
      for (let r = 0; r < R; r++) sum += weights[SPLIT + j * R + r] * z[r]
      h[j] += sum
    }
    const inner = normalize(h, scale)
    const y = gradient ? h.slice() : h
    const outer = normalize(y)
    for (let j = 0; j < D; ++j) target[offset + j] += y[j] / divisor
    if (gradient) tape.push({ i, z, h, y, inner, outer, offset, divisor })
  }
  for (let j = 0; j < regions.length; j++) {
    const [a, b] = regions[j]
    const offset = (2 * j + 1) * D
    pooled.fill(0, offset, offset + D)
    for (let i = a; i < b; i++) token(i, pooled, offset, b - a)
  }
  for (let j = 0; j < text.length / 1024; j++) {
    const offset = (2 * j + 1) * D
    text.fill(0, offset, offset + D)
    token(start + j, text, offset, 1)
  }
  function backward(dt, dq) {
    for (const { i, z, h, y, inner, outer, offset, divisor } of tape) {
      const d = (i >= start ? dt : dq).slice(offset, offset + D)
      if (divisor > 1) for (let j = 0; j < D; j++) d[j] /= divisor
      reverse(d, y, outer)
      reverse(d, h, inner, scale)
      for (let r = 0; r < R; r++) {
        let dz = 0
        for (let j = 0; j < D; j++) {
          const k = SPLIT + j * R + r
          gradient[k] += d[j] * z[r]
          dz += weights[k] * d[j]
        }
        for (let j = 0; j < H; j++) gradient[r * H + j] += dz * gated[i * H + j]
      }
    }
  }
  return { features: { ...features, text, pooled }, backward }
}

// Match the independent field scores from the boundary experiment. A span can
// have many internal BPE pieces, but cannot begin or end inside a word.
const word = (s) => /[\p{L}\p{N}]/u.test(s)
function inner(s, i) {
  return i > 0 && i < s.length && (/[\uDC00-\uDFFF]/.test(s[i]) || (word(s[i - 1]) && word(s[i])))
}
export function decodeCompact(schema, { text, off }, { state, logits }, opts = {}) {
  const keys = Object.keys(schema)
  const stride = keys.length + 1
  const fields = {},
    spans = {},
    scores = []
  const left = [],
    right = []
  for (const [i, [a, b]] of off.entries()) {
    if (b <= a) continue
    if (!inner(text, a)) left.push(i)
    if (!inner(text, b)) right.push(i)
  }
  for (const [f, key] of keys.entries()) {
    function value(i, channel) {
      const j = (3 * i + channel) * stride
      return logits[j + f + 1] - logits[j]
    }
    const sum = [0]
    for (let i = 0; i < off.length; i++) sum.push(sum[i] + value(i, 0))
    let top = -Infinity,
      rival = -Infinity,
      best
    for (const a of left) {
      for (const b of right) {
        if (b < a) continue
        const n = b - a + 1
        const edge = value(a, 1) + value(b, 2)
        const total = sum[b + 1] - sum[a]
        const rank = 0.5 * edge + (0.65 * total) / n ** 0.65
        if (rank > top) {
          rival = top
          top = rank
          best = { a, b, edge, mass: total / n }
        } else if (rank > rival) rival = rank
      }
    }
    if (!best) continue
    const live = state[4 * f + 1] - state[4 * f]
    const strength = 0.25 * best.edge + 0.3 * best.mass + 0.2 * live + 0.3 * Math.min(6, top - rival)
    const confidence = 1 / (1 + Math.exp((4 - strength) / 2))
    if (!(confidence >= (opts.confidenceThreshold ?? 0.5))) continue
    const raw = text.slice(off[best.a][0], off[best.b][1])
    const v = raw.trim()
    if (!v) continue
    const start = off[best.a][0] + raw.length - raw.trimStart().length
    fields[key] = v
    spans[key] = { text: v, start, end: start + v.length, confidence }
    scores.push(confidence)
  }
  return { fields, spans, scores }
}
