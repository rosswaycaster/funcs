// English slot grammar. The program contains only field indices, fixed branch
// tags, counts, flags and fingerprints. Fingerprints keep examples out of the
// file, but common phrases can still be guessed. Treat trained files as private.
import { sha256Bytes } from './utils.mjs'
import { fieldLayout } from './reader-cartridge.mjs'

const version = 1
const maxDepth = 5
const maxExamples = 4096
const maxEntries = 16384
const EMPTY = 0,
  SPLIT = 1,
  GROUP = 2,
  WHOLE = 3,
  SUFFIX = 4,
  POSSESSIVE = 5,
  OPEN = 6
const groups = [
  ['(', ')'],
  ['[', ']'],
  ['{', '}']
]
const words = /[^\s()\[\]{}]+|[()\[\]{}]/gu
const separatePunctuation = /[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]/gu
const direction = /^(?:in|on|at|to|into|onto|towards?|inside|within|upon|under|over)$/
const possessive = /^(?:my|your|her|his|our|their|its|\S+['’]s)$/
const determiner =
  /^(?:the|another|other|an?|that|this|some|any|these|those|it|more|something|everything|one|whole)$/
const introduction = /^(?:named|called|entitled|titled|labeled|name|label|title)$/
const relation = /^(?:by|with|of|as|for|from|is|are|be|or|and)$/
const modal = /^(?:please|thanks|will|can|would|could|you|i|me|kindly|want|need|like|wish|have|just|d|to|go)$/

const encoder = new TextEncoder()
function fingerprint(value) {
  const bytes = sha256Bytes(encoder.encode(JSON.stringify(value)))
  let hex = ''
  for (let i = 0; i < 12; i++) hex += bytes[i].toString(16).padStart(2, '0')
  return hex
}

function tokenize(input, punctuation) {
  if (typeof input !== 'string' || input.length > 50000) throw Error('Expected one short message')
  return Array.from(input.matchAll(punctuation ? separatePunctuation : words), (match) => {
    const raw = match[0],
      w = raw.toLowerCase()
    const c = /^\d+$/.test(w) ? 'D' + w.length : possessive.test(w) ? 'P' : direction.test(w) ? 'R' : w
    return { i: match.index, j: match.index + raw.length, raw, w, c }
  })
}

const labelled = (token) => token.k !== undefined
const phrase = (tokens) => tokens.map((t) => t.w).join(' ')
const count = (counts, key) => counts.set(key, (counts.get(key) || 0) + 1)
const most = (counts) => [...counts].sort((a, b) => b[1] - a[1])[0] || []
const histogram = (counts) => [...counts].map(([word, n]) => [fingerprint(word), n])

// Reverse chaining allows longest-suffix lookup in a single pass, even when a
// cartridge supplies a large dictionary and an input contains many tokens.
function suffixHash(tokens) {
  let hash = ''
  for (let i = tokens.length - 1; i >= 0; i--) hash = fingerprint([tokens[i].w, hash])
  return hash
}

// Each row has one vote per separator class between the outermost labels.
function separator(rows) {
  const votes = new Map()
  for (const tokens of rows) {
    const first = tokens.findIndex(labelled),
      last = tokens.findLastIndex(labelled)
    const seen = new Set()
    for (let i = first + 1; i < last; i++) if (!labelled(tokens[i])) seen.add(tokens[i].c)
    for (const marker of seen) count(votes, marker)
  }
  const [marker, support] = most(votes)
  return support >= rows.length / 3 ? marker : null
}

function branch(rows, keys, depth, marker) {
  const group = groups.findIndex(([start]) => start === marker)
  const end = groups[group]?.[1]
  const left = [],
    right = []
  const forms = new Map(),
    before = new Map(),
    after = new Map()
  for (const tokens of rows) {
    const first = tokens.findIndex(labelled),
      last = tokens.findLastIndex(labelled)
    const matches = (t) => t.c === marker && !labelled(t)
    let i = tokens.findIndex((t, j) => j > first && j < last && matches(t))
    if (i < 0) i = tokens.findIndex(matches)
    if (i < 0) continue
    left.push(tokens.slice(0, i))
    right.push(tokens.slice(i + 1, end === tokens.at(-1)?.w ? -1 : undefined))
    count(forms, tokens[i].w)
    if (i) count(before, tokens[i - 1].c)
    if (i + 1 < tokens.length) count(after, tokens[i + 1].c)
  }
  const children = [learn(left, keys, depth + 1), learn(right, keys, depth + 1)]
  if (end) {
    const optional = rows.some((ts) => !ts.some((t) => t.c === marker) && ts.some(labelled))
    return [GROUP, group, optional, ...children]
  }
  return [
    SPLIT,
    fingerprint(marker),
    /^D\d+$/.test(marker),
    histogram(forms),
    histogram(before),
    histogram(after),
    ...children
  ]
}

function learn(rows, keys, depth) {
  const counts = new Map()
  for (const tokens of rows) {
    const roles = new Set(tokens.filter(labelled).map((t) => t.k))
    for (const role of roles) count(counts, role)
  }
  const [role, n] = most(counts)
  if (!n) return [EMPTY]
  const marker = counts.size >= 2 && depth < maxDepth ? separator(rows) : null
  if (marker) return branch(rows, keys, depth, marker)

  const index = keys.indexOf(role)
  const belongs = (t) => t.k === role
  const positives = rows.filter((ts) => ts.some(belongs))
  if (positives.filter((ts) => ts.every(belongs)).length >= 0.95 * n) {
    const exceptions = new Set(rows.filter((ts) => !ts.some(labelled)).map(phrase))
    return [WHOLE, index, [...exceptions].map(fingerprint)]
  }
  if (positives.filter((ts) => ts.at(-1)?.k === role).length >= 0.9 * n) {
    const suffixes = new Set(positives.map((ts) => suffixHash(ts.filter(belongs))))
    if (suffixes.size < n) return [SUFFIX, index, [...suffixes]]
  }

  // Learn instruction words that occur outside spans more often than inside.
  const balance = new Map()
  for (const tokens of rows)
    for (const t of tokens) {
      balance.set(t.w, (balance.get(t.w) || 0) + (labelled(t) ? -1 : 1))
    }
  const cues = [...balance].filter(([, votes]) => votes > 0).map(([word]) => fingerprint(word))
  for (const [other, support] of counts) {
    if (other === role) continue
    const forms = rows.map((ts) => ts.filter((t) => t.k === other)).filter((ts) => ts.length)
    const genitive = forms.filter((ts) => ts[0].c === 'P' || ts.at(-1).w === 's').length
    const prefix = positives.filter((ts) => ts[0]?.k === other).length
    if (genitive < 0.8 * support || prefix < 0.5 * support) continue
    // Only single-token forms can match the possessive predicate.
    const seen = new Set(forms.filter((ts) => ts.length === 1 && ts[0].c === 'P').map(phrase))
    return [POSSESSIVE, index, cues, keys.indexOf(other), [...seen].map(fingerprint)]
  }
  return [OPEN, index, cues, positives.some((ts) => ts[0]?.k === role)]
}

export function trainFrames(rows, schema, punctuation = false) {
  flag(punctuation)
  const layout = fieldLayout(schema)
  const keys = layout.map(([key]) => key)
  if (!Array.isArray(rows) || rows.length > maxExamples) throw Error('Invalid frame training set')
  const samples = rows.map(({ input, spans }) => {
    const tokens = tokenize(input, punctuation)
    for (const [key, range] of Object.entries(spans)) {
      if (
        !keys.includes(key) ||
        !Array.isArray(range) ||
        range.length !== 2 ||
        !Number.isInteger(range[0]) ||
        !Number.isInteger(range[1]) ||
        range[0] < 0 ||
        range[0] >= range[1] ||
        range[1] > input.length
      )
        throw Error('Invalid frame span')
      for (const t of tokens) if (t.i >= range[0] && t.j <= range[1]) t.k = key
    }
    return tokens
  })
  const program = [version, fingerprint(layout), learn(samples, keys, 0)]
  openFrames(program, schema, punctuation)
  return program
}

function capture(key, tokens) {
  if (!tokens.length) return {}
  return { [key]: { start: tokens[0].i, end: tokens.at(-1).j } }
}

function splitAt(marker, numeric, forms, before, after, left, right) {
  return (tokens) => {
    let best = -1,
      high = -1
    for (let i = 1; i < tokens.length - 1; i++) {
      const t = tokens[i]
      if (fingerprint(t.c) !== marker) continue
      const score =
        Math.log1p(forms.get(fingerprint(t.w)) || 0) +
        Math.log1p(before.get(fingerprint(tokens[i - 1].c)) || 0) +
        Math.log1p(after.get(fingerprint(tokens[i + 1].c)) || 0)
      if (score > high) {
        high = score
        best = i
      }
    }
    if (best < 0 && numeric) {
      best = tokens.findIndex((t, i) => i > 0 && i < tokens.length - 1 && /^[A-Z]{2,4}$/.test(t.raw))
    }
    if (best < 0) return {}
    return { ...left(tokens.slice(0, best)), ...right(tokens.slice(best + 1)) }
  }
}

function grouped([start, end], optional, left, right) {
  return (tokens) => {
    const i = tokens.findIndex((t) => t.c === start),
      j = tokens.findLastIndex((t) => t.c === end)
    if (i >= 0 && j > i) return { ...left(tokens.slice(0, i)), ...right(tokens.slice(i + 1, j)) }
    if (!optional || i >= 0 || j >= 0) return {}
    const gap = tokens.findLastIndex((t, p) => p > 0 && t.i - tokens[p - 1].j >= 2)
    return right(gap > 0 ? tokens.slice(gap) : tokens)
  }
}

function ending(key, suffixes) {
  return (tokens) => {
    let hash = '',
      start = tokens.length
    for (let i = tokens.length - 1; i >= 0; i--) {
      hash = fingerprint([tokens[i].w, hash])
      if (suffixes.has(hash)) start = i
    }
    return capture(key, tokens.slice(start))
  }
}

function qualified(key, other, seen, anchor) {
  const cue = (w) => anchor(w) && !determiner.test(w) && !relation.test(w)
  return (tokens) => {
    let a = 0,
      b = tokens.length
    if (tokens[0]?.c === 'P' && seen.has(fingerprint(tokens[0].w))) a = 1
    else if (tokens[1]?.w === 's' && b >= 3) a = 2
    const qualifier = capture(other, tokens.slice(0, a))
    if (!a && tokens[a]?.w === 'the') a++
    if (a < b && cue(tokens[a].w)) {
      a++
      const p = tokens.findIndex((t, i) => i >= a && i < a + 4 && introduction.test(t.w))
      if (p >= 0) a = p + 1
    }
    if (a < b && cue(tokens[b - 1].w)) b--
    return { ...qualifier, ...capture(key, tokens.slice(a, b)) }
  }
}

function residual(key, starts, known, anchor) {
  return (tokens) => {
    let a = starts ? 0 : 1,
      b = tokens.length
    while (a < b && (determiner.test(tokens[a].w) || known(tokens[a].w) || modal.test(tokens[a].w))) a++
    const bridge = tokens.findIndex((t, i) => i >= a && i <= a + 2 && t.w === 'by')
    if (bridge >= 0) a = bridge + 1
    while (a < b && (determiner.test(tokens[a].w) || known(tokens[a].w))) a++
    while (a < b && ((anchor(tokens[b - 1].w) && !determiner.test(tokens[b - 1].w)) || tokens[b - 1].w === 's')) b--
    if (b - a === 1 && (a <= 1 || determiner.test(tokens[a - 1].w) || known(tokens[a - 1].w))) return {}
    return capture(key, tokens.slice(a, b))
  }
}

function check(valid) {
  if (!valid) throw Error('Invalid frame program')
}

function digest(value) {
  check(typeof value === 'string' && value.length === 24 && /^[0-9a-f]+$/.test(value))
  return value
}

function index(value, limit) {
  check(Number.isInteger(value) && value >= 0 && value < limit)
  return value
}

function flag(value) {
  check(typeof value === 'boolean')
  return value
}

// Strict, finite grammar. Copy tables and scalars during opening so subsequent
// mutations of the deserialized program cannot affect a live predictor.
export function openFrames(program, schema, punctuation = false) {
  flag(punctuation)
  const layout = fieldLayout(schema)
  check(Array.isArray(program) && program.length === 3 && program[0] === version)
  check(program[1] === fingerprint(layout))
  const lexicon = new Set(
    layout.flatMap(([, , description]) => description.toLowerCase().match(/[a-z]{4,}/g) || [])
  )
  const key = (value) => layout[index(value, layout.length)][0]
  let budget = maxEntries

  function table(entries, counted = false) {
    check(Array.isArray(entries) && entries.length <= budget)
    budget -= entries.length
    const result = new Map()
    let total = 0
    for (const entry of entries) {
      if (counted) {
        check(Array.isArray(entry) && entry.length === 2)
        const [hash, count] = entry
        check(Number.isInteger(count) && count > 0 && (total += count) <= maxExamples)
        result.set(digest(hash), count)
      } else result.set(digest(entry), true)
    }
    check(result.size === entries.length)
    return result
  }

  function read(node, depth) {
    const lengths = [1, 8, 5, 3, 3, 5, 4]
    check(depth <= maxDepth && Array.isArray(node))
    const op = index(node[0], lengths.length)
    check(node.length === lengths[op])
    if (op === EMPTY) return () => ({})
    if (op === GROUP) {
      return grouped(
        groups[index(node[1], groups.length)],
        flag(node[2]),
        read(node[3], depth + 1),
        read(node[4], depth + 1)
      )
    }
    if (op === SPLIT) {
      const forms = table(node[3], true)
      check(forms.size > 0)
      return splitAt(
        digest(node[1]),
        flag(node[2]),
        forms,
        table(node[4], true),
        table(node[5], true),
        read(node[6], depth + 1),
        read(node[7], depth + 1)
      )
    }
    const role = key(node[1]),
      dictionary = table(node[2])
    if (op === WHOLE) return (ts) => (dictionary.has(fingerprint(phrase(ts))) ? {} : capture(role, ts))
    if (op === SUFFIX) {
      check(dictionary.size > 0)
      return ending(role, dictionary)
    }
    const known = (word) => lexicon.has(word) || dictionary.has(fingerprint(word))
    const anchor = (word) => known(word) || (word.endsWith('s') && known(word.slice(0, -1)))
    if (op === POSSESSIVE) {
      const other = key(node[3])
      check(other !== role)
      return qualified(role, other, table(node[4]), anchor)
    }
    return residual(role, flag(node[3]), known, anchor)
  }

  const predict = read(program[2], 0)
  return (input) => {
    const spans = predict(tokenize(input, punctuation))
    const fields = Object.fromEntries(
      Object.entries(spans).map(([key, span]) => [key, input.slice(span.start, span.end)])
    )
    return { fields, spans }
  }
}
