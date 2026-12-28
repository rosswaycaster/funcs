import { sha256Bytes } from './utils.mjs'

// Capture common *shapes* of boundaries, never particular numbers or names.
const openings = ['(', '[', '{', '<', '|', '/', ',', ';', ':']
const gap = (text, i) => (/^\s\S/u.test(text.slice(i, i + 2)) ? openings.indexOf(text[i + 1]) + 1 : 0)
const code = (t) => (/^\d+$/u.test(t) ? Math.min(t.length, 8) : /^\p{Lu}{2,4}$/u.test(t) ? 9 : 0)

function major(xs) {
  const tally = new Map()
  for (const x of xs) {
    const n = (tally.get(x) || 0) + 1
    if (n >= 0.75 * xs.length) return x
    tally.set(x, n)
  }
  return 0
}

// Deterministic fingerprints avoid saving raw tokens. As with other hashed
// vocabulary features, someone with a dictionary could test guesses.
function fingerprint(text) {
  const bytes = sha256Bytes(new TextEncoder().encode(text))
  return Array.from(bytes.subarray(0, 12), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function fitRecall(train, schema) {
  const keys = Object.keys(schema)
  const rules = keys.map((k) => {
    const samples = train.flatMap(({ input, labels }) =>
      labels.filter((l) => l.key === k).map((l) => ({ input, start: l.start, end: l.end }))
    )
    if (samples.length < 4) return [0, 0, 0, 0, []]
    const sizes = samples.map((s) => s.end - s.start).sort((a, b) => a - b)
    const right = major(samples.map((s) => gap(s.input, s.end)))
    const prefixes = right
      ? samples.flatMap((s) => {
          const parts = s.input.slice(s.start, s.end).split(/\s+/u)
          return parts.length > 1 ? [fingerprint(parts[0])] : []
        })
      : []
    return [
      samples.length >= 0.95 * train.length ? 1 : 0,
      right,
      Math.max(5, Math.round(0.6 * sizes[Math.floor(sizes.length / 2)])),
      major(samples.map((s) => code(s.input.slice(s.end).trim().split(/\s/u)[0]))),
      [...new Set(prefixes)]
    ]
  })
  // A cue must recur outside the labels and never appear inside one.
  const context = new Map(),
    labeled = new Set()
  for (const row of train) {
    const found = new Set()
    for (const m of row.input.matchAll(/\S+/gu)) {
      const word = m[0].toLowerCase()
      if (row.labels.some((l) => m.index < l.end && m.index + m[0].length > l.start)) labeled.add(word)
      else found.add(word)
    }
    for (const word of found) context.set(word, (context.get(word) ?? 0) + 1)
  }
  const cues = [...context]
    .filter(([word, n]) => n >= 2 && word.length >= 4 && !labeled.has(word))
    .map(([word]) => fingerprint(word))
  return validateRecall({ keys, rules, cues }, schema)
}

export function validateRecall(stats, schema) {
  const keys = Object.keys(schema)
  const uint = (v, max) => Number.isInteger(v) && v >= 0 && v <= max
  const valid = (rule) => {
    if (!Array.isArray(rule) || rule.length !== 5) return false
    const [mandatory, right, min, boundary, prefixes] = rule
    return (
      uint(mandatory, 1) &&
      uint(right, openings.length) &&
      uint(min, 1 << 20) &&
      uint(boundary, 9) &&
      Array.isArray(prefixes) &&
      prefixes.length <= 768 &&
      prefixes.every((s) => typeof s === 'string' && /^[0-9a-f]{24}$/u.test(s))
    )
  }
  if (
    !stats ||
    Object.keys(stats).length !== 3 ||
    !Array.isArray(stats.cues) ||
    stats.cues.length > 768 ||
    !stats.cues.every((v) => typeof v === 'string' && /^[0-9a-f]{24}$/u.test(v)) ||
    !Array.isArray(stats.keys) ||
    !Array.isArray(stats.rules) ||
    stats.keys.length !== keys.length ||
    stats.rules.length !== keys.length ||
    !keys.every((key, i) => key === stats.keys[i] && valid(stats.rules[i]))
  ) {
    throw Error('Invalid boundary recovery metadata')
  }
  return stats
}

const overlap = (a, b) => a.end > b.start && a.start < b.end

// Apply only to schemas that passed the caller's leave-one-out frame gate.
export function improve(stats, text, frame, probe, result) {
  const fields = { ...result.fields },
    spans = { ...result.spans }
  for (const [i, key] of stats.keys.entries()) {
    const [mandatory, right, min, , prefixes] = stats.rules[i]
    const p = probe.spans[key],
      f = frame.spans[key]
    function add(s) {
      if (!s || Object.values(spans).some((t) => overlap(s, t))) return
      const value = text.slice(s.start, s.end)
      spans[key] = { start: s.start, end: s.end, text: value, confidence: Math.max(0.5, s.confidence ?? 0.5) }
      fields[key] = value
    }

    // Never overwrite an accepted span. For a nearly universal field,
    // both scorers must agree on the end. Restore the parser's narrower
    // span only if the extra prefix is itself another independently
    // identified field, or a single learned context cue.
    if (fields[key] != null) continue
    if (mandatory && f && p && p.end === f.end && p.start < f.start) {
      const prefix = text.slice(p.start, f.start).trimEnd()
      const adjacent = Object.values(spans).some((s) => s.start === p.start && s.end === p.start + prefix.length)
      const cue = !/\s/u.test(prefix) && stats.cues.includes(fingerprint(prefix.toLowerCase()))
      if (adjacent || cue) add(f)
    }
    if (!right || fields[key] != null) continue

    // Recover a new multiword name if its first component and the separator
    // immediately following it both match the role's training examples.
    if (
      p &&
      p.confidence >= 0.3 &&
      gap(text, p.end) === right &&
      p.text.includes(' ') &&
      prefixes.includes(fingerprint(p.text.split(' ')[0]))
    )
      add(p)

    // A single substantial token between another role's recurrent code
    // and this role's separator needs no prior spelling match.
    for (const [k, s] of Object.entries(frame.spans)) {
      if (k === key) continue
      const marker = stats.rules[stats.keys.indexOf(k)]?.[3]
      if (!marker) continue
      const m = /^\s(\S+)\s(\S+)/u.exec(text.slice(s.end))
      if (!m || code(m[1]) !== marker || m[2].length < Math.max(6, min)) continue
      const end = s.end + m[0].length
      if (gap(text, end) === right) add({ start: end - m[2].length, end })
    }
  }
  return { fields, spans }
}
