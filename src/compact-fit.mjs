import { adapted } from './compact.mjs'
import { parameters, backward } from './reader-fit.mjs'
import { ADAPTER_SIZE, saveHead } from './reader-cartridge.mjs'

const F = Float32Array

function supervision(row, off, keys) {
  const bounds = keys.map(() => null)
  for (const { key, start, end, text } of row.labels) {
    const a = off.findIndex(([l, r]) => r > start && r > l)
    const b = off.findLastIndex(([l, r]) => l < end && r > l)
    if (a < 0 || b < a || row.input.slice(off[a][0], off[b][1]).trim() !== text.trim())
      throw Error(row.where + '.' + key + ' must cover complete Compact tokens.')
    bounds[keys.indexOf(key)] = [a, b]
  }
  return { states: bounds.map((span) => +!!span), bounds }
}

// Independent membership/start/end losses plus the contrastive edge objective.
// Other locations compete for each edge, especially its immediate neighbors.
export function edgeGradient(bounds, grad, n, m) {
  const stride = m + 1
  const positives = bounds.reduce((sum, span) => (span ? sum + span[1] - span[0] + 3 : sum), 0)
  const total = n * 3 * m + positives * 11
  const present = bounds.filter(Boolean).length
  const d = new F(n)
  const push = (idx, f, g) => {
    grad[idx + f + 1] += g
    grad[idx] -= g
  }
  for (let i = 0; i < grad.length; i += stride) {
    for (let j = 1; j < stride; ++j) grad[i + j] -= grad[i]
    grad[i] = 0
  }
  for (let f = 0; f < m; f++)
    for (let channel = 0; channel < 3; channel++) {
      const [a, b] = bounds[f] ?? [-1, -1]
      const edge = channel === 1 ? a : b
      let top = -Infinity
      for (let i = 0; i < n; i++) {
        const pos = (3 * i + channel) * stride
        const y = channel === 0 ? i >= a && i <= b : i === edge
        const value = grad[pos + 1 + f]
        grad[pos + 1 + f] = 0
        push(pos, f, ((1 / (1 + Math.exp(-value)) - Number(y)) * (y ? 12 : 1)) / total)
        d[i] = 0.65 * value + (Math.abs(i - edge) === 1 ? 1.2 : 0)
        top = Math.max(top, d[i])
      }
      if (!channel || edge < 0) continue
      let sum = 0
      for (let i = 0; i < n; i++) sum += d[i] = Math.exp(d[i] - top)
      for (let i = 0; i < n; i++)
        push((3 * i + channel) * stride, f, (0.42 * 0.65 * (d[i] / sum - Number(i === edge))) / (2 * present))
    }
}

function randomStream(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

function adapter(random) {
  const w = new F(ADAPTER_SIZE),
    g = new F(w.length),
    first = new F(w.length),
    second = new F(w.length)
  for (let j = 0; j < 768 * 6; j++) w[j] = (2 * random() - 1) * 0.036
  function step(i, steps) {
    const rate = 0.008 * (0.55 + 0.45 * Math.cos((Math.PI * i) / steps))
    const correction = Math.sqrt(1 - 0.999 ** (i + 1)) / (1 - 0.9 ** (i + 1))
    for (let j = 0; j < w.length; j++) {
      first[j] = 0.9 * first[j] + 0.1 * g[j]
      second[j] = 0.999 * second[j] + 0.001 * g[j] * g[j]
      w[j] -= (rate * correction * first[j]) / (Math.sqrt(second[j]) + 1e-8)
    }
    g.fill(0)
  }
  return { w, g, step }
}

export async function fitCompact(reader, tier, schema, train, progress = () => {}) {
  const { engine } = reader
  const keys = Object.keys(schema)
  const rows = train.map((row, i) => {
    const encoded = reader.encode(row.input)
    progress('encoding', Math.round((100 * (i + 1)) / train.length))
    return { ...supervision(row, encoded.off, keys), encoded }
  })
  const net = await parameters(engine)
  const random = randomStream(971)
  const update = adapter(random)
  const batch = Math.min(8, rows.length)
  const steps = Math.max(50, Math.ceil((4 * rows.length) / batch))
  const order = []
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < batch; j++) {
      if (!order.length) {
        order.push(...rows)
        for (let k = order.length - 1; k > 0; k--) {
          const at = Math.floor(random() * (k + 1))
          ;[order[k], order[at]] = [order[at], order[k]]
        }
      }
      const { states, bounds, encoded } = order.pop()
      const pass = adapted(encoded, update.w, update.g)
      backward(
        net,
        { features: pass.features, states },
        {
          backward: pass.backward,
          loss: (grad, n, m) => edgeGradient(bounds, grad, n, m)
        }
      )
    }
    net.step(i, steps, 0.0012)
    update.step(i, steps)
    progress('fitting', Math.round(((i + 1) * 100) / steps))
  }
  const previous = engine.head.slice()
  try {
    net.save()
    const payload = new Uint8Array(previous.length + update.w.byteLength)
    payload.set(engine.head)
    payload.set(new Uint8Array(update.w.buffer), previous.length)
    return saveHead(tier, schema, payload, undefined, { rank: 6, samples: rows.length })
  } finally {
    engine.head.set(previous)
  }
}
