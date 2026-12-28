// Reader fits only the head. Compact also passes input gradients to its rank-six
// adapter. Dense products and AdamW use the same SIMD kernels in Node and workers.
import { readerKernel } from './reader.mjs'
import { normalize } from './reader-decode.mjs'
import { gelu } from './reader-engine.mjs'
import { saveHead } from './reader-cartridge.mjs'

const F = Float32Array
const width = 160
const dot = (a, i, b, j, n) => {
  let s = 0
  for (let k = 0; k < n; k++) s += a[i + k] * b[j + k]
  return s
}

// A label describes either a literal range in this message, or a field-level
// decision. No locating "true" or "false" and no keyword-derived targets.
export function targets(row, encoded, keys) {
  const { off } = encoded
  const labels = new Int32Array(3 * off.length)
  const states = keys.map((k) => (typeof row.output[k] === 'boolean' ? 2 + Number(row.output[k]) : 0))
  for (const { start, end, key, text, kind } of row.labels) {
    if ((kind === 'number' || kind === 'date') && normalize(text.trim(), kind) == null)
      throw Error(row.where + '.' + key + ' requires a literal number or YYYY-MM-DD date in the text.')
    const a = off.findIndex(([, b]) => b > start)
    const b = off.findLastIndex(([s]) => s < end)
    if (a < 0 || b < a || b - a >= 20 || row.input.slice(off[a][0], off[b][1]).trim() !== text)
      throw Error(row.where + '.' + key + ' must cover 1–20 complete Reader tokens.')
    const k = keys.indexOf(key)
    for (let i = a; i <= b; i++) {
      if (labels[3 * i]) throw Error(row.where + '.' + key + ' overlaps another Reader label.')
      labels[3 * i] = k + 1
    }
    labels[3 * a + 1] = labels[3 * b + 2] = k + 1
    states[k] = 1
  }
  return { features: encoded.features, labels, states }
}

export async function parameters(engine) {
  const bytes = await readerKernel('reader_fit.wasm')
  const {
    instance: { exports: simd }
  } = await WebAssembly.instantiate(bytes)
  const { layout, head } = engine
  const size = layout.reduce((n, t) => n + t.shape.reduce((a, b) => a * b, 1), 0)
  const start = Number(simd.__heap_base)
  const scratch = start + 16 * size
  const limit = 512 * 1024
  simd.memory.grow(Math.ceil((scratch + 16 * limit) / 65536))
  const mem = simd.memory.buffer
  const x = new F(mem, scratch, limit)
  const y = new F(mem, scratch + 4 * limit, limit)
  const dy = new F(mem, scratch + 8 * limit, limit)
  const dx = new F(mem, scratch + 12 * limit, limit)
  const tensors = {}
  let cursor = start
  for (const { key, offset, shape, tiled } of layout) {
    const [h, d = 1] = shape
    const w = new F(mem, cursor, h * d),
      g = new F(mem, cursor + 4 * size, h * d)
    const stored = new F(head.buffer, head.byteOffset + offset, tiled ? h : h * d)
    const q = tiled ? new Int8Array(head.buffer, stored.byteOffset + 4 * h, h * d) : null
    const idx = (i, j) => (i & ~15) * d + 16 * j + (i & 15)
    if (!tiled) w.set(stored)
    else for (let i = 0; i < h; i++) for (let j = 0; j < d; j++) w[i * d + j] = stored[i] * q[idx(i, j)]
    tensors[key] = {
      w,
      g,
      h,
      d,
      save() {
        if (!w.every(Number.isFinite)) throw Error('Non-finite reader parameters')
        if (!tiled) return stored.set(w)
        for (let i = 0; i < h; i++) {
          let max = 1e-15
          for (let j = 0; j < d; j++) max = Math.max(max, Math.abs(w[i * d + j]))
          stored[i] = max / 127
          for (let j = 0; j < d; j++) q[idx(i, j)] = Math.round(w[i * d + j] / stored[i])
        }
      }
    }
    cursor += 4 * h * d
  }

  function linear(tape, name, a, stop = false) {
    const { w, g, h, d } = tensors[name + '.weight']
    const bias = tensors[name + '.bias']
    const n = a.length / d
    if (!Number.isInteger(n) || d % 16 || a.length > limit || n * h > limit)
      throw Error('Invalid Reader tensor: ' + name)
    x.set(a)
    simd.dense(x.byteOffset, w.byteOffset, y.byteOffset, n, d, h)
    const result = y.slice(0, n * h)
    for (let j = 0; j < result.length; j++) result[j] += bias.w[j % h]
    tape[name] = (up) => {
      for (let j = 0; j < up.length; j++) bias.g[j % h] += up[j]
      x.set(a)
      dy.set(up)
      if (!stop) dx.fill(0, 0, a.length)
      simd.backward(
        x.byteOffset,
        w.byteOffset,
        dy.byteOffset,
        stop ? 0 : dx.byteOffset,
        g.byteOffset,
        n,
        d,
        h
      )
      if (!stop) return dx.slice(0, a.length)
    }
    return result
  }

  function norm(tape, name, x) {
    const scale = tensors[name + '.weight'],
      bias = tensors[name + '.bias']
    const z = new F(x.length),
      y = new F(x.length),
      inv = new F(x.length / width)
    for (let i = 0; i < x.length; i += width) {
      let mu = 0,
        v = 0
      for (let j = i; j < i + width; j++) mu += x[j] / width
      for (let j = i; j < i + width; j++) v += (x[j] - mu) ** 2
      const s = (inv[i / width] = 1 / Math.sqrt(v / width + 1e-5))
      for (let j = i; j < i + width; j++) {
        z[j] = (x[j] - mu) * s
        y[j] = z[j] * scale.w[j - i] + bias.w[j - i]
      }
    }
    tape[name] = (up) => {
      const dx = new F(x.length)
      for (let i = 0; i < x.length; i += width) {
        let mean = 0,
          proj = 0
        for (let j = i; j < i + width; j++) {
          scale.g[j - i] += up[j] * z[j]
          bias.g[j - i] += up[j]
          dx[j] = up[j] * scale.w[j - i]
          mean += dx[j] / width
          proj += (dx[j] * z[j]) / width
        }
        for (let j = i; j < i + width; j++) dx[j] = (dx[j] - mean - z[j] * proj) * inv[i / width]
      }
      return dx
    }
    return y
  }

  function step(i, steps, peak) {
    const rate = peak
      ? peak * (0.55 + 0.45 * Math.cos((Math.PI * i) / steps))
      : 0.00008 + (0.00142 * (1 + Math.cos((Math.PI * i) / steps))) / 2
    const correction = Math.sqrt(1 - 0.999 ** (i + 1)) / (1 - 0.9 ** (i + 1))
    simd.step(start, start + 4 * size, start + 8 * size, start + 12 * size, size, rate, correction)
  }
  return {
    linear,
    norm,
    type: tensors['typecode.weight'],
    step,
    save() {
      for (const t of Object.values(tensors)) t.save()
    }
  }
}

function softmax(z, i, n) {
  let top = -Infinity,
    sum = 0
  for (let j = i; j < i + n; j++) top = Math.max(z[j], top)
  for (let j = i; j < i + n; j++) sum += z[j] = Math.exp(z[j] - top)
  for (let j = i; j < i + n; j++) z[j] /= sum
}
function ce(z, i, n, y, weight) {
  softmax(z, i, n)
  z[i + y]--
  for (let j = i; j < i + n; j++) z[j] *= weight
}
function activation(tape, key, x) {
  const y = x.map(gelu)
  tape[key] = (up) => {
    for (let i = 0; i < x.length; i++) {
      const u = x[i]
      up[i] *= (u ? y[i] / u : 0.5) + u * 0.39894228 * Math.exp(-0.5 * u * u)
    }
    return up
  }
  return y
}

// Pool independent evidence for each query, including record-level attention.
// Return the softmax derivative to the span scores as well as the value vectors.
function pool(tape, key, z, attention, count) {
  const n = z.length / width
  const out = new F(count * width)
  for (let f = 0; f < count; f++) {
    softmax(attention, f * n, n)
    for (let i = 0; i < n; i++)
      for (let c = 0; c < width; c++) out[f * width + c] += attention[f * n + i] * z[i * width + c]
  }
  tape[key] = (up, dz) => {
    const da = new F(n * count)
    for (let f = 0; f < count; f++) {
      const mean = dot(up, f * width, out, f * width, width)
      for (let i = 0; i < n; i++) {
        const w = attention[f * n + i]
        da[f * n + i] = w * (dot(up, f * width, z, i * width, width) - mean)
        for (let c = 0; c < width; c++) dz[i * width + c] += w * up[f * width + c]
      }
    }
    return da
  }
  return out
}

export function backward(net, { features: { pooled, types, text }, states, labels }, compact) {
  const tape = {}
  const linear = (key, a, stop) => net.linear(tape, key, a, stop)
  const n = text.length / 1024,
    m = types.length,
    stride = m + 1
  const x = activation(tape, 'gx', linear('text', text, !compact))
  const windows = new F(n * 480)
  for (let i = 0; i < n; i++)
    for (let b = -1; b <= 1; b++)
      if (i + b >= 0 && i + b < n)
        windows.set(x.subarray((i + b) * width, (i + b + 1) * width), (3 * i + b + 1) * width)
  const conv = activation(tape, 'gc', linear('ctx', windows))
  for (let i = 0; i < conv.length; i++) conv[i] += x[i]
  const z = net.norm(tape, 'xnorm', conv)
  const query = linear('query', pooled, !compact)
  for (let i = 0; i < m; i++)
    for (let c = 0; c < width; c++) query[i * width + c] += 1.6 * net.type.w[types[i] * width + c]
  const q = net.norm(tape, 'qnorm', query)
  const k = linear('key_proj', q),
    v = linear('val_proj', z),
    other = linear('other', z)
  const logits = new F(3 * n * stride),
    att = new F(m * n)
  for (let t = 0; t < 3 * n; t++) {
    logits[t * stride] = other[t]
    for (let f = 0; f < m; f++) {
      const score = dot(v, t * 64, k, (3 * f + (t % 3)) * 64, 64) / 8
      logits[t * stride + 1 + f] = score
      if (t % 3 === 0) att[f * n + t / 3] = 0.55 * (score - other[t])
    }
  }
  const ev = pool(tape, 'evidence', z, att, m)
  const pairs = new F(320 * m)
  for (let i = 0; i < m; i++) {
    pairs.set(q.subarray(160 * i, 160 * (i + 1)), 320 * i)
    pairs.set(ev.subarray(160 * i, 160 * (i + 1)), 320 * i + 160)
  }
  const state = linear('decision', activation(tape, 'gj', linear('joint', pairs)))
  const weight = types.reduce((s, t) => s + (t === 4 ? 2.5 : 1), 0)
  for (let f = 0; f < m; f++) {
    if (compact) ce(state, 4 * f, 4, states[f], 0.36 / m)
    else ce(state, 4 * f, 4, states[f], (0.26 * (types[f] === 4 ? 2.5 : 1)) / weight)
  }
  const dp = tape.joint(tape.gj(tape.decision(state)))
  const dq = new F(q.length),
    dz = new F(z.length),
    de = new F(ev.length)
  for (let i = 0; i < m; i++) {
    dq.set(dp.subarray(320 * i, 320 * i + 160), 160 * i)
    de.set(dp.subarray(320 * i + 160, 320 * (i + 1)), 160 * i)
  }
  const da = tape.evidence(de, dz)
  const grad = logits.slice()
  let df
  if (compact) {
    compact.loss(grad, n, m)
  } else {
    const focus = linear('focus', z)
    const record = linear(
      'record',
      pool(
        tape,
        'live',
        z,
        new F(2 * n).map((_, i) => focus[(i % n) * 2 + Math.floor(i / n)]),
        2
      )
    )
    ce(record, 0, 2, +states.some(Boolean), 0.12)
    const dr = tape.live(tape.record(record), dz)
    df = tape.focus(focus.map((_, i) => dr[(i % 2) * n + (i >> 1)]))
    const total = labels.reduce((s, y) => s + (y ? 3 : 1), 0)
    for (let t = 0; t < 3 * n; t++) ce(grad, t * stride, stride, labels[t], (labels[t] ? 3 : 1) / total)
    // Reverse loss. Each field must pick a boundary, or elect absence.
    for (let f = 0; f < m; f++)
      for (const edge of [1, 2]) {
        const dist = new F(n + 1),
          best = new Int32Array(n)
        let target = 0
        for (let i = 0; i < n; i++) {
          const t = 3 * i + edge,
            b = t * stride
          if (labels[t] === f + 1) target = i + 1
          for (let j = 1; j < stride; j++) if (logits[b + j] > logits[b + best[i]]) best[i] = j
          dist[i + 1] = logits[b + 1 + f] - 0.55 * logits[b] - 0.45 * logits[b + best[i]]
        }
        ce(dist, 0, n + 1, target, (0.18 * (target ? 1 : 0.33)) / (2 * m))
        for (let i = 0; i < n; i++) {
          const b = (3 * i + edge) * stride,
            g = dist[i + 1]
          grad[b + 1 + f] += g
          grad[b] -= 0.55 * g
          grad[b + best[i]] -= 0.45 * g
        }
      }
  }
  const dv = new F(v.length),
    dk = new F(k.length)
  for (let t = 0; t < 3 * n; t++) {
    const b = t * stride
    other[t] = grad[b]
    for (let f = 0; f < m; f++) {
      const evidence = t % 3 === 0 ? 0.55 * da[f * n + t / 3] : 0
      other[t] -= evidence
      const g = (grad[b + 1 + f] + evidence) / 8
      for (let c = 0; c < 64; c++) {
        const a = t * 64 + c,
          r = (3 * f + (t % 3)) * 64 + c
        dv[a] += g * k[r]
        dk[r] += g * v[a]
      }
    }
  }
  const doff = tape.other(other),
    dval = tape.val_proj(dv),
    dkey = tape.key_proj(dk)
  for (let i = 0; i < dq.length; i++) dq[i] += dkey[i]
  const dquery = tape.qnorm(dq)
  for (let i = 0; i < m; i++)
    for (let j = 0; j < width; j++) net.type.g[types[i] * width + j] += 1.6 * dquery[i * width + j]
  const dpool = tape.query(dquery)
  for (let i = 0; i < dz.length; i++) dz[i] += (df ? df[i] : 0) + doff[i] + dval[i]
  const dx = tape.xnorm(dz)
  const dw = tape.ctx(tape.gc(dx.slice()))
  for (let i = 0; i < n; i++)
    for (let b = -1; b <= 1; b++)
      if (i + b >= 0 && i + b < n)
        for (let c = 0; c < width; c++) dx[(i + b) * width + c] += dw[(3 * i + b + 1) * width + c]
  const dtext = tape.text(tape.gx(dx))
  if (compact) compact.backward(dtext, dpool)
}

export async function fitHead(engine, tier, schema, rows, progress = () => {}) {
  const net = await parameters(engine)
  const batch = Math.min(rows.length, 6)
  const steps = Math.max(48, Math.ceil((rows.length * 6) / batch))
  let seed = 2312,
    order = []
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < batch; j++) {
      if (!order.length) {
        order = rows.slice()
        for (let k = order.length - 1; k > 0; k--) {
          seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
          const at = seed % (k + 1)
          ;[order[k], order[at]] = [order[at], order[k]]
        }
      }
      backward(net, order.pop())
    }
    net.step(i, steps)
    if (i % 4 === 0) progress('fitting', Math.round(((i + 1) / steps) * 100))
  }
  const original = engine.head.slice()
  try {
    net.save()
    return saveHead(tier, schema, engine.head)
  } finally {
    engine.head.set(original)
  }
}
