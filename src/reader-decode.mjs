// One shared decoder for training reports, CLI cartridges and browser inference.
const kinds = ['string', 'number', 'date', 'boolean']
const words = (s) =>
  s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replaceAll('_', ' ')
export function pack(tok, { schema, text }) {
  const keys = Object.keys(schema)
  const ids = [tok.clsId],
    regions = [],
    types = []
  for (const key of keys) {
    const f = schema[key],
      label = words(key)
    let desc = (f.description ?? '')
      .trim()
      .replace(/[.?!]+$/, '')
      .replace(/^\.+/, '')
    if (desc.toLowerCase().startsWith(label + ' ')) desc = desc.slice(label.length).trim()
    const query = (label + ' ' + desc).trim()
    if (!query || !kinds.includes(f.type)) throw new TypeError('Invalid field ' + key)
    ids.push(tok.fldId)
    const a = ids.length
    ids.push(...tok.encodeNoSpecial(query).slice(0, 11))
    regions.push([a, ids.length])
    types.push(1 + kinds.indexOf(f.type))
  }
  ids.push(tok.sepId)
  const start = ids.length
  const encoded = tok.encodeWithOffsets(text)
  if (!keys.length || !text.trim() || start + encoded.ids.length + 1 > 512)
    throw new RangeError('Provide a schema and message within 512 tokens combined.')
  ids.push(...encoded.ids, tok.sepId)
  return { args: [ids, regions, types, start, encoded.ids.length], off: encoded.offsets }
}

export function normalize(s, kind, flag) {
  if (kind === 'string') return s || null
  if (kind === 'boolean') return flag > 0.5
  if (kind === 'number') {
    const m = s.match(/^[$€£]?\s*(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)$/)
    if (m) {
      const n = Number(m[1].replaceAll(',', ''))
      if (Number.isFinite(n)) return n
    }
  }
  if (kind === 'date' && /^\d{4}-\d\d-\d\d$/.test(s) && !s.startsWith('0000')) {
    const d = new Date(s + 'T00:00:00Z')
    if (Number.isFinite(+d) && d.toISOString().slice(0, 10) === s) return s
  }
  return null
}

function logProbs(z, width) {
  const out = new Float64Array(z.length)
  for (let i = 0; i < z.length; i += width) {
    let high = -Infinity,
      sum = 0
    for (let j = i; j < i + width; j++) high = Math.max(high, z[j])
    for (let j = i; j < i + width; j++) sum += Math.exp(z[j] - high)
    for (let j = i; j < i + width; j++) out[j] = z[j] - high - Math.log(sum)
  }
  return out
}

const terms = (s) => new Set(words(s).match(/[a-z]{3,}/g))
function near(text, start, end, role, rivals) {
  let l = 0,
    r = 0,
    u = 0,
    v = 0
  for (const m of text.toLowerCase().matchAll(/[a-z]{3,}/g)) {
    const a = m.index,
      b = a + m[0].length
    if (a < end && b > start) continue
    const z = 1 / (1 + (b <= start ? start - b : a - end) / 5)
    if (role.has(m[0])) {
      if (b <= start) l = Math.max(l, z)
      else r = Math.max(r, z)
    } else if (rivals.has(m[0])) {
      if (b <= start) u = Math.max(u, z)
      else v = Math.max(v, z)
    }
  }
  return [l, r, u, v, Math.max(l, r) - Math.max(u, v)]
}
const strength = (p) => -Math.log(Math.max(1e-6, 1 - p))
const sigmoid = (x) => 1 / (1 + Math.exp(-x))

// Generate candidate values once. Use only schema, message and shared model outputs.
export function candidates({ text, schema }, off, { logits, polarity, live }) {
  const keys = Object.keys(schema),
    width = keys.length + 1
  const logp = logProbs(logits, width),
    active = sigmoid(live[1] - live[0])
  const at = (i, t, k) => logp[(3 * i + t) * width + k + 1]
  const proposals = []
  for (let i = 0; i < off.length; i++)
    for (const [k, key] of keys.entries()) {
      const left = at(i, 1, k)
      if (left <= -5.5) continue
      const kind = schema[key].type,
        spans = []
      let total = 0,
        flag = 0
      for (let j = i; j < Math.min(off.length, i + 20); j++) {
        total += at(j, 0, k)
        flag += sigmoid(polarity[2 * j + 1] - polarity[2 * j])
        const right = at(j, 2, k),
          inside = total / (j - i + 1)
        spans.push({ j, avg: (left + right + 2 * inside) / 4, pol: flag / (j - i + 1), right, inside })
      }
      for (const { j, avg, pol, right, inside } of spans.sort((a, b) => b.avg - a.avg).slice(0, 3)) {
        if (avg < -4) break
        const raw = text.slice(off[i][0], off[j][1]),
          s = raw.trim()
        const value = normalize(s, kind, pol)
        if (value === null) continue
        const p = Math.exp(avg) * active * (kind === 'boolean' ? Math.max(pol, 1 - pol) : 1)
        proposals.push({
          key,
          value,
          p,
          i,
          j,
          left,
          right,
          inside,
          kind,
          s,
          a: off[i][0] + raw.indexOf(s),
          b: off[j][1]
        })
        break
      }
    }
  proposals.sort((x, y) => y.p - x.p || y.i - x.i || y.j - x.j || y.key.localeCompare(x.key))
  const accepted = []
  for (const q of proposals) {
    if (!accepted.some((o) => o.key === q.key || (o.i <= q.j && q.i <= o.j))) accepted.push(q)
  }
  const peak = accepted[0]?.p ?? 0
  const hints = keys.map((k) => terms(k + ' ' + (schema[k].description ?? '')))
  return accepted.map((q) => {
    const { key, value, p, i, j, kind, s, a, b } = q
    const others = keys.filter((k) => k !== key && schema[k].type === kind)
    const rivals = new Set(others.flatMap((k) => [...hints[keys.indexOf(k)]]))
    const clash = Math.max(0, ...proposals.filter((x) => x.key === key && (x.j < i || x.i > j)).map((x) => x.p))
    const alt = Math.max(0, ...proposals.filter((x) => x.key !== key && x.i <= j && i <= x.j).map((x) => x.p))
    const features = [
      p,
      strength(p),
      active,
      strength(active),
      peak,
      strength(peak),
      accepted.length,
      accepted.length / keys.length,
      others.length,
      clash,
      alt,
      p - Math.max(alt, clash),
      Math.exp(q.left),
      Math.exp(q.right),
      Math.exp(q.inside),
      ...kinds.flatMap((t) => (t === kind ? [1, p, strength(p)] : [0, 0, 0])),
      ...near(text, a, b, hints[keys.indexOf(key)], rivals),
      a / text.length,
      s.length / text.length,
      +/[a-z0-9]/i.test(text[a - 1] ?? ''),
      +/[a-z0-9]/i.test(text[b] ?? ''),
      +/^[A-Z]/.test(s),
      +/[0-9]/.test(s)
    ]
    return { key, value, p, features, start: a, end: a + s.length }
  })
}

// Word and bigram hashes provide a sparse text component for the linear readout.
export function buckets(text) {
  const ts = (text.toLowerCase().match(/[a-z]+|[?!.]|\d+/g) ?? []).map((t) => (/^\d/.test(t) ? '#' : t))
  const parts = ['^', ...ts, '$']
  const ids = new Set()
  for (const s of [...ts, ...parts.slice(1).map((v, i) => parts[i] + ' ' + v)]) {
    let h = 2166136261
    for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
    ids.add(h & 8191)
  }
  return [...ids]
}

export function select(config, context, text, options, threshold = config.cut) {
  const { gate, rank } = config
  let z = gate.bias
  for (let i = 0; i < context.length; i++) z += context[i] * gate.weights[i] * config.scale
  for (const id of buckets(text)) z += gate.weights[context.length + id]
  const fields = []
  const spans = {}
  const scores = []
  for (const { key, value, p, features, start, end, direct } of options) {
    const x = [...features, z, Math.max(0, Math.min(0.75, z)), Math.max(0.55, Math.min(1, z)), z * p]
    const logit = x.reduce((v, a, i) => v + ((a - rank.mean[i]) / rank.scale[i]) * rank.coef[i + 1], rank.coef[0])
    const score = sigmoid(logit)
    if (!Number.isFinite(score)) throw new Error('Invalid confidence')
    const confidence = direct ?? score
    if (confidence >= (direct == null ? threshold : Math.max(0.975, threshold))) {
      fields.push([key, value])
      scores.push(confidence)
      if (start != null) spans[key] = { start, end, text: text.slice(start, end), confidence }
    }
  }
  return { fields: Object.fromEntries(fields), spans, scores }
}

function softmax(a) {
  const m = Math.max(...a),
    w = Array.from(a, (v) => Math.exp(v - m))
  const s = w.reduce((x, y) => x + y, 0)
  return w.map((v) => v / s)
}

// The old decoder only predicted booleans attached to a token. A direct
// decision is also allowed, with its own absence evidence and calibration.
export function options(row, off, out, trained = false) {
  const props = candidates(row, off, out)
  const act = softmax(out.live)[1]
  const values = []
  for (const [i, key] of Object.keys(row.schema).entries()) {
    const binary = row.schema[key].type === 'boolean'
    const [absent, span, f, t] = softmax(out.state.slice(4 * i, 4 * i + 4))
    const matches = props.filter((p) => p.key === key)
    if (!matches.length && binary) matches.push(null)
    for (const q of matches) {
      const direct = t > f,
        prob = binary ? Math.max(f, t) : span
      const p = q?.p ?? 0,
        agrees = +(binary && q && q.value === direct) || 0
      // Combine the two sources of polarity evidence in probability space.
      const value = binary ? t - f + (q ? (q.value ? 1 : -1) * p * 0.65 : 0) > 0 : q.value
      const feats = q ? [...q.features] : Array(38).fill(0)
      if (!q) {
        feats[2] = act
        feats[4] = props[0]?.p || 0
        feats[6] = props.length
        feats[7] = props.length / Object.keys(row.schema).length
        feats[24] = 1
      }
      const vote = binary ? (value ? t : f) : span
      feats.push(
        prob,
        absent,
        vote,
        Math.max(0, -Math.log(Math.max(1e-6, 1 - vote))),
        prob * p,
        +binary,
        +!!q,
        agrees,
        Math.abs(p - prob),
        binary ? Math.abs(f - t) : 0
      )
      values.push({
        key,
        value: trained && binary ? direct : value,
        p,
        features: feats,
        start: binary ? null : q.start,
        end: q?.end,
        direct: trained && binary ? Math.max(f, t) : null
      })
    }
  }
  return values
}
