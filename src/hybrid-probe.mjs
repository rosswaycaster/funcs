// Few-shot word probe. Learn start/end/inside jointly by dual ridge regression,
// then collapse the solution into input-space weights. No rows survive the fit.
const D = 1024
const LIMIT = 768
// Language-level cues only. We keep each category independent of the schema.
const lexicon = new Map()
const groups = [
  'a an the',
  'this that these those another some any',
  'my our their her his your its',
  'to into on onto at in from for under with within near by about',
  'please would could can will',
  'and or of',
  'is are was be were have',
  'named entitled titled called',
  'i you me we'
]
groups.forEach((group, i) => group.split(' ').forEach((word) => lexicon.set(word, String(i))))
const cls = (word) => lexicon.get(word.toLowerCase()) ?? shape(word)
// FHY1 fixes the feature map and span scorer. Only the threshold depends on
// the number of examples. Changing the map requires a new format version.
const F = Float32Array
const spec = {
  // first/last subwords, then the preceding/following word
  blocks: [
    [0.5, 'first', D, 0],
    [0.5, 'last', 2 * D, 0],
    [0.06, 'x', 0, -1],
    [0.06, 'x', 0, 1]
  ],
  size: 4 * D,
  a: 0.12 + 0.5 + 0.6 + 0.05 + 0.2 + 0.08 + 0.05 + 1 + 0.3 + 0.3 + 0.1,
  sparse: [
    0.5,
    0.6 * 0.707 ** 2,
    0.6 * 0.707 ** 2,
    ...Array(4).fill(0.05 * 0.25),
    ...Array(3).fill(0.2 * 0.577 ** 2),
    0,
    0.08 * 0.707 ** 2,
    0.08 * 0.707 ** 2,
    0.05 * 0.707 ** 2,
    0.05 * 0.707 ** 2,
    0.3 * 0.65 ** 2,
    0.3 * 0.65 ** 2,
    0.3 * 0.6 ** 2,
    0.3 * 0.2 ** 2,
    0.3 * 0.5 ** 2,
    0.3 * 0.65 ** 2,
    0.3 * 0.5 ** 2,
    0.3 * 0.2 ** 2,
    0,
    0,
    0,
    0,
    0.1 * 0.7 ** 2,
    0.1 * 0.7 ** 2
  ]
}
const names = (schema) => {
  const keys = Object.keys(schema)
  if (!keys.length || keys.length > 20 || keys.some((k) => schema[k]?.type !== 'string')) {
    throw Error('Probe requires 1–20 string fields')
  }
  return keys
}

function hash(s) {
  let n = 2166136261
  for (let i = 0; i < s.length; i++) n = Math.imul(n ^ s.charCodeAt(i), 16777619)
  return n >>> 0
}

function shape(w) {
  if (/^\p{Nd}/u.test(w)) return '#' + [...w].length
  if (w === '^' || w === '$') return w
  if (w.toUpperCase() !== w.toLowerCase()) {
    if (w === w.toUpperCase()) return 'CAP'
    if (w === w.toLowerCase()) return 'LOW'
  }
  if (/^\p{Lu}/u.test(w)) return 'TITLE'
  return /^[\p{L}\p{N}]/u.test(w) ? '?' : w
}

// Aligned word features. Attach punctuation to its neighbor except bracket
// delimiters which frequently touch both edges of a multiword value.
export function segments(text, punctuation) {
  return text.matchAll(punctuation ? /[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]/gu : /[^\s()[\]]+|[()[\]]/gu)
}

function words({ text, off, features }, punctuation) {
  const h = features.text
  if (h.length !== D * off.length) throw Error('Reader hidden dimension mismatch')
  const ws = []
  for (const m of segments(text, punctuation)) {
    if (ws.length >= LIMIT) throw Error('Hybrid input exceeds the word limit.')
    const start = m.index,
      end = start + m[0].length
    const first = off.findIndex(([, b]) => b > start)
    const last = off.findLastIndex(([a]) => a < end)
    if (first < 0 || last < first) throw Error('Reader token does not cover word')
    const x = new F(D)
    for (let i = first; i <= last; i++) {
      for (let j = 0; j < D; j++) x[j] += h[i * D + j]
    }
    for (let j = 0; j < D; j++) x[j] /= last - first + 1
    ws.push({
      word: m[0],
      start,
      end,
      x,
      first: h.subarray(first * D, (first + 1) * D),
      last: h.subarray(last * D, (last + 1) * D)
    })
  }
  return ws
}

function center(ws) {
  const means = new F(3 * D)
  for (const { x, first, last } of ws) {
    for (let j = 0; j < D; j++) {
      means[j] += x[j]
      means[D + j] += first[j]
      means[2 * D + j] += last[j]
    }
  }
  for (let i = 0; i < means.length; i++) means[i] /= ws.length
  return means
}

function embed(ws, means, { blocks, size, a, sparse }) {
  let depth = 0
  for (let i = 0; i < ws.length; i++) {
    const item = ws[i]
    const vector = new F(size)
    let offset = 0
    for (const [weight, part, base, delta] of blocks) {
      const data = ws[i + delta]?.[part]
      if (data) {
        let norm = 0
        for (let j = 0; j < D; j++) {
          const v = data[j] - means[base + j]
          vector[offset + j] = v
          norm += v * v
        }
        const scale = Math.sqrt(weight / a / Math.max(1e-12, norm))
        for (let j = 0; j < D; j++) vector[offset + j] *= scale
      }
      offset += D
    }
    const at = (j) => (j < 0 ? '^' : (ws[j]?.word ?? '$'))
    const context = [i, i - 1, i + 1, i - 3, i - 2, i + 2, i + 3].map((j) => at(j).toLowerCase())
    const shapes = [i - 1, i, i + 1].map((j) => shape(at(j)))
    const right = ws.length - i - 1
    const values = [
      ...context,
      ...shapes,
      shapes.join(''),
      Math.min(4, i),
      Math.min(4, right),
      Math.min(i, 1),
      Math.min(right, 1)
    ]
    // Internal spaces carry information in titles. Ignore leading/trailing padding.
    if (item.word === ')' || item.word === ']') depth = Math.max(0, depth - 1)
    values.push(
      i ? Math.min(2, item.start - ws[i - 1].end) : 0,
      right ? Math.min(2, ws[i + 1].start - item.end) : 0,
      depth
    )
    if (item.word === '(' || item.word === '[') depth++
    const tags = [-2, -1, 0, 1, 2].map((d) => cls(at(i + d)))
    values.push(...tags)
    values.push(null, null, null, null) // reserved feature channels
    for (const direction of [-1, 1]) {
      let tag = null
      for (let distance = 1; distance <= 6; distance++) {
        const s = at(i + distance * direction)
        if ('()[]^$'.includes(s) || /^\p{Nd}/u.test(s) || lexicon.has(s.toLowerCase())) {
          tag = cls(s) + Math.min(distance, 3)
          break
        }
      }
      values.push(tag)
    }
    item.ids = values.map((v, j) => (v == null || !sparse[j] ? null : hash(String.fromCharCode(j) + v)))
    item.vector = vector
  }
}

// Solve (11ᵀ + XXᵀ + λI)A = Y, where the unweighted intercept is a constant
// extra coordinate. The dense word view and discrete features are orthogonal.
function solve(ws, y, channels, spec, reg) {
  const n = ws.length
  const L = new Float64Array(n * n)
  const { a, sparse, size } = spec
  for (let i = 0; i < n; i++) {
    const v = ws[i].vector
    for (let j = 0; j <= i; j++) {
      const u = ws[j].vector
      let z = 1
      for (let k = 0; k < size; k++) z += u[k] * v[k]
      for (let k = 0; k < sparse.length; k++)
        if (ws[i].ids[k] != null && ws[i].ids[k] === ws[j].ids[k]) z += sparse[k] / a
      for (let k = 0; k < j; k++) z -= L[i * n + k] * L[j * n + k]
      L[i * n + j] = i === j ? Math.sqrt(z + reg) : z / L[j * n + j]
    }
  }
  for (const sign of [1, -1]) {
    for (let i = sign > 0 ? 0 : n - 1; i >= 0 && i < n; i += sign) {
      const row = y[i]
      for (let j = i - sign; j >= 0 && j < n; j -= sign) {
        const z = sign > 0 ? L[i * n + j] : L[j * n + i]
        for (let k = 0; k < channels; k++) row[k] -= z * y[j][k]
      }
      for (let k = 0; k < channels; k++) row[k] /= L[i * n + i]
    }
  }
}

function labels(ws, keys, row) {
  const m = keys.length
  const y = ws.map(() => {
    const target = new Float64Array(3 * (m + 1))
    target[m] = target[2 * m + 1] = target[3 * m + 2] = 1
    return target
  })
  for (const { key, start, end } of row.labels) {
    const k = keys.indexOf(key)
    const left = ws.findIndex((w) => w.start === start)
    const right = ws.findIndex((w) => w.end === end)
    if (k < 0 || left < 0 || right < left)
      throw Error((row.where ?? 'Example') + '.' + key + ' needs complete words.')
    for (let j = left; j <= right; j++) {
      if (!y[j][m]) throw Error((row.where ?? 'Example') + '.' + key + ' overlaps another field.')
      y[j][m] = 0
      y[j][k] = 1
    }
    y[left][2 * m + 1] = y[right][3 * m + 2] = 0
    y[left][m + 1 + k] = y[right][2 * (m + 1) + k] = 1
  }
  return y
}

export function fitProbe(schema, rows, punctuation) {
  const keys = names(schema)
  const channels = 3 * (keys.length + 1)
  const grouped = [],
    y = []
  for (const row of rows) {
    const ws = words(row.encoded, punctuation)
    if (!ws.length || y.length + ws.length > LIMIT)
      throw Error('Probe needs 1–' + LIMIT + ' words in the training split.')
    grouped.push(ws)
    y.push(...labels(ws, keys, row))
  }
  if (!y.length) throw Error('No probe training examples')
  const ws = grouped.flat()
  const means = center(ws)
  for (const group of grouped) embed(group, means, spec)
  solve(ws, y, channels, spec, 0.04)

  // W = XᵀA. Emit only aggregate weights, with features hashed into a
  // sparse dictionary. A dictionary hash is not a secrecy guarantee.
  const dense = new Float64Array(spec.size * channels)
  const sparse = new Map(),
    bias = new F(channels)
  for (let i = 0; i < ws.length; i++) {
    const { vector, ids } = ws[i],
      alpha = y[i]
    for (let c = 0; c < channels; c++) {
      bias[c] += alpha[c]
      for (let j = 0; j < spec.size; j++) dense[c * spec.size + j] += vector[j] * alpha[c]
    }
    for (let k = 0; k < ids.length; k++) {
      const id = ids[k]
      if (id == null) continue
      if (!sparse.has(id)) sparse.set(id, new F(channels))
      const t = sparse.get(id)
      for (let c = 0; c < channels; c++) t[c] += (spec.sparse[k] / spec.a) * alpha[c]
    }
  }
  const scale = dense.reduce((a, v) => Math.max(a, Math.abs(v)), 1e-12) / 32767
  if (!Number.isFinite(scale)) throw Error('Unstable probe fit')
  const num = 3 + means.length + channels + sparse.size * (channels + 1)
  const bytes = new Uint8Array(4 * num + 2 * dense.length)
  const headers = new F(bytes.buffer, 0, num)
  headers.set([1, sparse.size, scale])
  let cursor = 3
  headers.set(means, cursor)
  cursor += means.length
  headers.set(bias, cursor)
  cursor += channels
  const hashes = new Uint32Array(bytes.buffer, cursor * 4, sparse.size)
  cursor += sparse.size
  let index = 0
  for (const [key, v] of sparse) {
    hashes[index++] = key
    headers.set(v, cursor)
    cursor += channels
  }
  const quantized = new Int16Array(bytes.buffer, num * 4, dense.length)
  for (let i = 0; i < dense.length; i++) quantized[i] = Math.round(dense[i] / scale)
  return bytes
}

export function openProbe(schema, payload, { samples, punctuation }) {
  const keys = names(schema)
  const channels = 3 * (keys.length + 1)
  if (!(payload instanceof Uint8Array) || payload.length < 3 * 4 || payload.length > 8000000)
    throw Error('Invalid probe size')
  const buffer = Uint8Array.from(payload).buffer
  const headers = new F(buffer, 0, 3)
  const [version, n, scale] = headers
  const threshold = Math.fround(samples < 32 ? 1.02 : 1.12)
  const num = 3 + 3 * D + channels + n * (channels + 1)
  if (
    version !== 1 ||
    !Number.isInteger(n) ||
    n < 1 ||
    n > LIMIT * spec.sparse.length ||
    !(scale > 0 && scale < 100) ||
    4 * num + 2 * channels * spec.size !== payload.length
  )
    throw Error('Invalid probe dimensions')
  const means = new F(buffer, headers.length * 4, 3 * D)
  const bias = new F(buffer, means.byteOffset + means.byteLength, channels)
  const hashes = new Uint32Array(buffer, bias.byteOffset + bias.byteLength, n)
  const values = new F(buffer, hashes.byteOffset + hashes.byteLength, channels * n)
  for (const v of [means, bias, values]) {
    if (v.some((x) => !Number.isFinite(x) || Math.abs(x) > 1e6)) throw Error('Invalid probe weights')
  }
  const sparse = new Map()
  for (let i = 0; i < n; i++) sparse.set(hashes[i], values.subarray(i * channels, (i + 1) * channels))
  if (sparse.size !== n) throw Error('Duplicate hybrid feature')
  const weights = F.from(new Int16Array(buffer, num * 4), (x) => scale * x)
  return (encoded, opts = {}) => {
    const ws = words(encoded, punctuation)
    embed(ws, means, spec)
    const result = ws.map(({ vector, ids }) => {
      const z = bias.slice()
      for (let c = 0; c < channels; c++) {
        let s = 0
        for (let j = 0; j < vector.length; j++) s += vector[j] * weights[c * spec.size + j]
        z[c] += s
      }
      for (const id of ids) {
        const w = sparse.get(id)
        if (w) for (let c = 0; c < channels; c++) z[c] += w[c]
      }
      return z
    })
    return decodeProbe(keys, encoded.text, ws, result, threshold, opts)
  }
}

function decodeProbe(keys, text, ws, logits, threshold, opts) {
  const m = keys.length
  const fields = {},
    spans = {},
    scores = []
  for (let k = 0; k < m; k++) {
    let top = -Infinity,
      start,
      end
    for (let i = 0; i < ws.length; i++) {
      let sum = 0,
        depth = 0
      for (let j = i; j < ws.length; j++) {
        sum += logits[j][k] - Math.fround(0.1) - 0.25 * logits[j][m]
        // Prefer spans contained at the same bracket depth. Discount edges
        // that would leave another strong word from this field just outside.
        if (ws[j].word === '(' || ws[j].word === '[') depth++
        if (ws[j].word === ')' || ws[j].word === ']') depth--
        if (depth !== 0) continue
        const strength =
          sum / (j - i + 1) ** Math.fround(0.45) +
          Math.fround(0.6) * (logits[i][m + 1 + k] + logits[j][2 * (m + 1) + k]) -
          Math.fround(0.1) * ((logits[i - 1]?.[k] ?? 0) + (logits[j + 1]?.[k] ?? 0))
        if (strength > top) {
          top = strength
          start = ws[i].start
          end = ws[j].end
        }
      }
    }
    // A monotone evidence score with the fit-time threshold at 0.5.
    const confidence = 1 / (1 + Math.exp(-3 * (top - threshold)))
    if (start != null && confidence >= (opts.confidenceThreshold ?? 0.5)) {
      const value = text.slice(start, end)
      fields[keys[k]] = value
      spans[keys[k]] = { text: value, start, end, confidence }
      scores.push(confidence)
    }
  }
  return { fields, spans, scores }
}
