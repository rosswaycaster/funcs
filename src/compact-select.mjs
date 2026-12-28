// Greedy coverage of the unlabeled pool. Each summary is a few KB. The full
// encoder activations for the message can be discarded as soon as it is scored.
import { compactSchema, textId } from './train-task.mjs'
import { loadReader } from './reader.mjs'

function describe(reader, text) {
  const { features } = reader.encode(text)
  const { logits } = reader.engine.predict(features)
  const m = features.types.length
  const n = features.text.length / 1024
  const vec = new Float64Array(512 * (m + 1))
  vec.set(features.context.subarray(0, 512))
  let quality = 0
  const evidence = []
  for (let j = 0; j < m; j++) {
    const base = (j + 1) * 512
    let max = 0,
      total = 1
    for (let i = 0; i < n; i++) {
      const index = 3 * i * (m + 1)
      const weight = 1 / (1 + Math.exp(0.6 * (logits[index] - logits[index + j + 1])))
      max = Math.max(weight, max)
      total += weight
      for (let c = 0; c < 512; c++) vec[base + c] += weight * features.text[1024 * i + c]
    }
    for (let c = 0; c < 512; c++) vec[base + c] /= total
    quality += max / m
    evidence.push(max * max)
  }
  const words = text.toLowerCase().match(/[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? []
  return { vec, words, evidence, importance: 1 + 0.25 * quality + 0.35 * Math.min(1, words.length / 14) }
}

function patterns(words, freq) {
  const set = new Set()
  for (const seq of [words, words.map((w) => (freq.get(w) < 3 ? '*' : w))]) {
    const row = ['^', ...seq, '$']
    for (let k = 1; k <= 3; k++) for (let i = k; i <= row.length; i++) set.add(row.slice(i - k, i).join(' '))
  }
  return set
}

export function choose(reader, inputs, count, progress = () => {}) {
  const freq = new Map()
  const n = inputs.length
  const data = inputs.map((input, i) => {
    const d = describe(reader, input)
    for (const w of new Set(d.words)) freq.set(w, 1 + (freq.get(w) ?? 0))
    progress('selecting', Math.floor((95 * (i + 1)) / n))
    return d
  })
  const mean = new Float64Array(data[0].vec.length)
  for (const { vec } of data) for (let j = 0; j < mean.length; j++) mean[j] += vec[j] / n
  for (const d of data) {
    const x = d.vec
    let norm = 0
    for (let j = 0; j < x.length; j++) {
      x[j] -= mean[j]
      norm += x[j] * x[j]
    }
    norm = Math.max(1e-6, Math.sqrt(norm))
    for (let j = 0; j < x.length; j++) x[j] /= norm
    d.patterns = patterns(d.words, freq)
  }
  // A row contributes only the extra coverage over the current selection.
  const sim = new Float64Array(n * n)
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      const a = data[i],
        b = data[j]
      let dot = 0,
        common = 0
      for (let c = 0; c < mean.length; c++) dot += a.vec[c] * b.vec[c]
      for (const p of a.patterns) if (b.patterns.has(p)) common++
      sim[i * n + j] = sim[j * n + i] =
        (0.55 * common) / Math.sqrt(a.patterns.size * b.patterns.size) + 0.45 * Math.max(0, dot)
    }
  const covered = new Float64Array(n)
  const selected = new Set()
  // Early picks should also cover rarer fields. Saturate each field separately
  // so a common label cannot crowd out the others in a small annotation budget.
  const coveredFields = new Float64Array(data[0].evidence.length)
  while (selected.size < count) {
    let best = -1,
      top = -Infinity
    for (let i = 0; i < n; i++) {
      if (selected.has(i)) continue
      let extra = 0
      for (let j = 0; j < n; j++) extra += Math.max(0, sim[i * n + j] - covered[j])
      let fieldGain = 0
      for (let j = 0; j < coveredFields.length; j++)
        fieldGain += data[i].evidence[j] / (1 + 0.55 * coveredFields[j])
      const gain = extra * data[i].importance * (1 + 1.8 * fieldGain)
      if (gain > top) {
        best = i
        top = gain
      }
    }
    selected.add(best)
    for (let j = 0; j < coveredFields.length; j++) coveredFields[j] += data[best].evidence[j]
    for (let j = 0; j < n; j++) covered[j] = Math.max(covered[j], sim[best * n + j])
  }
  progress('selecting', 100)
  return [...selected].map((i) => inputs[i])
}

export async function selectExamples({ schema, inputs, count, tier = 'light' }, progress) {
  const normalized = compactSchema(schema)
  if (!Array.isArray(inputs) || inputs.length > 512 || inputs.some((x) => typeof x !== 'string' || !x.trim()))
    throw Error('Use up to 512 nonempty input strings.')
  const unique = new Map()
  for (const input of inputs) if (!unique.has(textId(input))) unique.set(textId(input), input)
  count ??= unique.size >= 32 ? 32 : 16
  if (![16, 32].includes(count) || unique.size < count)
    throw Error('Supply at least ' + count + ' distinct messages to select ' + count + '.')
  const reader = await loadReader(normalized, tier, progress, null, true)
  return choose(reader, [...unique.values()], count, progress)
}
