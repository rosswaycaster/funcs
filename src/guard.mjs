// Domain-agnostic neuro-symbolic guard layer for intent and extraction runtimes.
// Implements self-contradiction detection, pure-negation abstention, retraction focus,
// deterministic numeric/price/date/superlative pruning, option-name exclusions,
// tie-entropy abstention, and Act / Clarify / Escalate routing.
//
// Browser-safe & Node-safe zero-dependency ESM (no node:* imports).

import { buildOrthonormalMatrix, l2NormalizeInPlace } from './utils.mjs'

export function softmax4(a, b, c, d) {
  const maxLogit = Math.max(a, b, c, d)
  const expA = Math.exp(a - maxLogit)
  const expB = Math.exp(b - maxLogit)
  const expC = Math.exp(c - maxLogit)
  const expD = Math.exp(d - maxLogit)
  const invSum = 1 / (expA + expB + expC + expD)
  return [expA * invSum, expB * invSum, expC * invSum, expD * invSum]
}

export function dotProduct(vecA, vecB, length = vecA.length) {
  let sum = 0
  for (let i = 0; i < length; i++) {
    sum += vecA[i] * vecB[i]
  }
  return sum
}

export function parseCalibration(calibration, headerTemp = 1, headerNoneBias = 0) {
  const cal = calibration || {}
  return {
    calT: cal.cal_temperature ?? (Number.isFinite(headerTemp) && headerTemp > 1e-3 ? headerTemp : 1),
    calNB: cal.cal_none_bias ?? (Number.isFinite(headerNoneBias) ? headerNoneBias : 0),
    tauMap: cal.per_type_thresholds ?? cal.tau_by_type ?? {},
    defTau: cal.field_thresh ?? cal.tau ?? 0.45,
    scopeT: cal.scope_asserted_thresh ?? 0.45,
    pT: cal.pres_temperature ?? 1,
    pB: cal.pres_bias ?? 0,
    pTau: cal.presence_thresh ?? 0.45
  }
}

export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function defineHiddenProperty(target, key, value) {
  return Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  })
}

export function dedupeCandidates(candidates, includeField = false) {
  const seen = new Set()
  const out = []
  for (const cand of candidates) {
    const keyParts = [
      cand.id ?? null,
      cand.index ?? null,
      cand.value ?? null,
      cand.label ?? null,
      cand.meaning ?? null
    ]
    if (includeField) {
      keyParts.push(cand.field ?? null)
    }
    const key = JSON.stringify(keyParts)
    if (!seen.has(key)) {
      seen.add(key)
      out.push(cand)
    }
  }
  return out
}

export function fieldKeywords(fieldKey, fieldSpec) {
  const labels = [
    fieldKey,
    fieldKey.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim()
  ]
  if (typeof fieldSpec?.label === 'string') {
    labels.push(fieldSpec.label)
  }
  if (Array.isArray(fieldSpec?.aliases)) {
    for (const alias of fieldSpec.aliases) {
      if (typeof alias === 'string' && alias.trim()) {
        labels.push(alias.trim())
      }
    }
  }
  return [...new Set(labels.map(item => item.toLowerCase()).filter(Boolean))]
}

export function projectFmemVector(vector, projectorMatrix, inputDim, dim) {
  if (vector.length === dim) {
    return l2NormalizeInPlace(new Float32Array(vector))
  }
  if (vector.length !== inputDim || !projectorMatrix) {
    throw new RangeError(`Expected length ${dim} or ${inputDim}`)
  }
  const projected = new Float32Array(dim)
  for (let i = 0; i < dim; i++) {
    let acc = 0
    const rowOffset = i * inputDim
    for (let j = 0; j < inputDim; j++) {
      acc += projectorMatrix[rowOffset + j] * vector[j]
    }
    projected[i] = acc
  }
  return l2NormalizeInPlace(projected)
}

export function remapFmemMatrix({
  parsed,
  curLabels,
  findNewIdx,
  targetBank,
  dim,
  seed
}) {
  const savedLabels = parsed.labelIndex?.labels || []
  if (
    savedLabels.length === 0 ||
    (savedLabels.length === curLabels.length && savedLabels.every((lbl, i) => lbl === curLabels[i]))
  ) {
    return parsed.matrix
  }

  const savedSeed = (parsed.labelIndex?.projectorSeed ?? seed) + 1009
  const savedBank = buildOrthonormalMatrix(savedLabels.length + 1, dim, savedSeed)
  const slotPairs = []
  for (let oldIdx = 0; oldIdx < savedLabels.length; oldIdx++) {
    const newIdx = findNewIdx(savedLabels[oldIdx])
    if (newIdx >= 0) {
      slotPairs.push([newIdx, oldIdx])
    }
  }
  if (slotPairs.length === 0) {
    throw new Error('Incompatible .mem.func label set')
  }
  slotPairs.push([curLabels.length, savedLabels.length])

  const remapTransform = new Float64Array(dim * dim)
  const remapped = new Float32Array(dim * dim)
  for (const [newIdx, oldIdx] of slotPairs) {
    for (let r = 0; r < dim; r++) {
      for (let c = 0; c < dim; c++) {
        remapTransform[r * dim + c] += targetBank[newIdx * dim + r] * savedBank[oldIdx * dim + c]
      }
    }
  }
  for (let r = 0; r < dim; r++) {
    for (let c = 0; c < dim; c++) {
      let acc = 0
      for (let k = 0; k < dim; k++) {
        acc += remapTransform[r * dim + k] * parsed.matrix[k * dim + c]
      }
      remapped[r * dim + c] = acc
    }
  }
  return remapped
}

const RETRACTION_RE = /\b(?:actually(?:\s+no)?|wait\s*,?\s*no|scratch\s+that|never\s*mind|nevermind|on\s+second\s+thought|sorry\s*,?\s*(?:change\s+(?:it|that)\s+to|make\s+(?:it|that)|switch\s+to)|switch\s+to|go\s+with)\b/i

const ABORT_PHRASES_RE = /\b(?:don'?t\s+do\s+anything|do\s+not\s+do\s+anything|do\s+nothing|leave\s+(?:it|that|this|them|everything)\s+(?:untouched|alone|as\s+is)|touch\s+nothing|forget\s+it|never\s*mind\s*,\s*don'?t|cancel\s+everything|don'?t\s+offer\s+me\s+any\b[^.!?;]*\bat\s+all\b)\b/i

const POSITIVE_CUES_RE = /\b(?:instead|rather|go\s+(?:ahead\s+and|with)|please\s+(?:use|do|pick|book|give|show|make|select|take|refund|solo|archive|export|duplicate)|give\s+me|show\s+me|i\s+(?:need|want|prefer)|looking\s+for|(?:anything|everything|all)\s+except|take\s+whatever\s+is\s+left|except\b|without\b|excluding\b|other\s+than\b)\b/i

const OPPOSING_PAIRS = (
  'create:delete add:remove enable:disable lock:unlock open:close approve:reject ' +
  'show:hide start:stop mute:unmute freeze:unfreeze connect:disconnect activate:deactivate ' +
  'subscribe:unsubscribe install:uninstall mount:unmount publish:unpublish allow:block ' +
  'accept:decline include:exclude increase:decrease raise:lower assign:unassign ' +
  'archive:restore pause:resume encrypt:decrypt indoor:outdoor weekday:weekend ' +
  'online:offline hot:iced nonstop:1-stop aisle:window public:private monthly:annual ' +
  'wired:wireless ascending:descending uppercase:lowercase horizontal:vertical'
).split(' ').map(pair => pair.split(':'))

const SEMANTIC_OPPOSITES = [
  ...'create:remove add:delete duplicate:delete archive:unarchive pin:unpin widen:narrow enlarge:shrink grow:shrink speed:slow'
    .split(' ')
    .map(pair => pair.split(':')),
  ...OPPOSING_PAIRS
]

const STOPWORDS = new Set(
  (
    'a an the to of in on for with and or is are be it this that these those my your our me us ' +
    'any all do does did not no never dont please just only right now at by as from into out up down ' +
    'option options item items one ones thing something anything everything make want need like would ' +
    'could should can will must have has keep set get give show book take pick select choose use go ' +
    'ahead instead either both still also very too more less than least most under over below above ' +
    'wait actually sorry mind scratch whatever you them they we i im id'
  ).split(' ')
)

const NUMBER_WORDS = { pair: 2, couple: 2, dozen: 12 }
;(
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen ' +
  'fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety'
).split(' ').forEach((word, index) => {
  NUMBER_WORDS[word] = index <= 20 ? index : (index - 18) * 10
})

const DAY_ORDER = {}
;'mon monday tue tues tuesday wed wednesday thu thur thurs thursday fri friday sat saturday sun sunday'
  .split(' ')
  .forEach(word => {
    DAY_ORDER[word] =
      { m: 1, tu: 2, w: 3, th: 4, f: 5, sa: 6, su: 7 }[word.slice(0, 2)] ||
      { m: 1, t: 2, w: 3, f: 5, s: 6 }[word[0]]
  })

const GENERIC_CONTAINER_WORDS = new Set([
  'session', 'sessions', 'cut', 'cuts', 'class', 'classes', 'plan', 'plans',
  'mode', 'modes', 'type', 'types', 'setting', 'settings', 'service', 'services',
  'package', 'packages', 'tier', 'tiers', 'variant', 'variants'
])

function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, ' — ')
    .replace(/\s+/g, ' ')
    .trim()
}

function stemWord(word) {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`
  if (word.length > 4 && word.endsWith('es') && !/(ses|xes|zes)$/.test(word)) return word.slice(0, -1)
  if (word.length > 3 && word.endsWith('es') && /(ches|shes|xes|zes|ses)$/.test(word)) return word.slice(0, -2)
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1)
  return word
}

function contentTokens(text) {
  return (normalizeText(text).match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) || []).filter(
    token => !STOPWORDS.has(token)
  )
}

function stemmedTokenSet(text) {
  const tokens = new Set()
  for (const token of contentTokens(text)) {
    tokens.add(token)
    tokens.add(stemWord(token))
  }
  return tokens
}

function parseSpokenNumber(phrase) {
  const normalized = normalizeText(phrase)
  const digitMatch = normalized.match(/(\d+(?:\.\d+)?)/)
  if (digitMatch) return Number(digitMatch[1])
  if (/\bhalf\s+(?:a\s+)?dozen\b/.test(normalized)) return 6
  const multiDozen = normalized.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+dozen\b/)
  if (multiDozen) return NUMBER_WORDS[multiDozen[1]] * 12
  if (/\b(?:a\s+)?dozen\b/.test(normalized)) return 12
  if (/\b(?:a\s+)?(?:pair|couple)(?:\s+of)?\b/.test(normalized)) return 2
  for (const word of normalized.split(/\s+/)) {
    if (Object.hasOwn(NUMBER_WORDS, word)) return NUMBER_WORDS[word]
  }
  return null
}

/**
 * Split query on retraction / self-correction markers so we know what was retracted
 * vs what remains the active positive focus.
 */
export function splitCorrectionFocus(query) {
  const raw = String(query || '')
  const normalized = normalizeText(raw)
  const matches = []
  const globalRe = new RegExp(RETRACTION_RE.source, 'gi')
  let match
  while ((match = globalRe.exec(normalized)) !== null) {
    matches.push({ index: match.index, text: match[0], end: match.index + match[0].length })
  }
  if (matches.length === 0) {
    return { hasCorrection: false, preText: '', postText: normalized, effectiveQuery: raw }
  }

  const last = matches.at(-1)
  const afterLast = normalized.slice(last.end).replace(/^[\s,;:\-—]+/, '').trim()
  if (/^instead$/i.test(last.text) && afterLast.length <= 2) {
    const clauses = normalized
      .split(/[;—]|,\s*(?=(?:please|go|refund|solo|make|use|pick|do|give|show|book|take)\b)/i)
      .map(part => part.trim())
      .filter(Boolean)
    if (clauses.length >= 2) {
      const lastClause = clauses.at(-1).replace(/\binstead\b[.!?]*$/i, '').trim()
      return {
        hasCorrection: true,
        preText: clauses.slice(0, -1).join(' ; '),
        postText: lastClause,
        effectiveQuery: lastClause
      }
    }
  }

  const preText = normalized.slice(0, last.index).trim()
  const postText = afterLast.replace(/^(?:no|nope)\b[\s,:\-]*/i, '').trim()
  if (!postText || postText.length < 2) {
    return { hasCorrection: false, preText: '', postText: normalized, effectiveQuery: raw }
  }

  let effectiveQuery = postText
  if (/^(?:change\s+it\s+to|make\s+(?:it|that)|switch\s+to)\b/i.test(last.text) || /\bit\b/i.test(postText)) {
    const nounHints = contentTokens(preText).filter(
      token => !/^\d+$/.test(token) && !Object.hasOwn(NUMBER_WORDS, token)
    )
    if (nounHints.length > 0 && contentTokens(postText).length <= 3) {
      effectiveQuery = `${postText} ${nounHints.join(' ')}`
    }
  }

  return { hasCorrection: true, preText, postText, effectiveQuery }
}

/**
 * Extract numeric, price, day-of-week, superlative, and quantity constraints from query.
 */
export function parseNumericConstraints(query, focusText = null) {
  const q = normalizeText(focusText || query)
  const priceBounds = []
  const genericBounds = []
  const superlatives = []
  const dayBounds = []

  const pushBoundMatches = (re, op) => {
    for (const m of q.matchAll(re)) {
      const hasDollar = Boolean(m[1] || m[3] || m[5]) || /\b(?:price|cost|budget|quote|dollar|usd)\b/i.test(q)
      const val = Number(m[2] || m[4] || m[6])
      if (Number.isFinite(val)) {
        ;(hasDollar ? priceBounds : genericBounds).push({ op, val, hasDollar })
      }
    }
  }

  pushBoundMatches(
    /(?<!\bno\s+)\b(?:under|below|less\s+than|fewer\s+than)\s*(\$)?\s*(\d+(?:\.\d+)?)\b|(?<![><=])<\s*(\$)?\s*(\d+(?:\.\d+)?)\b/gi,
    '<'
  )
  pushBoundMatches(
    /\b(?:at\s+most|max(?:imum)?(?:\s+budget)?(?:\s+is|\s+of)?|no\s+more\s+than|up\s+to)\s*(\$)?\s*(\d+(?:\.\d+)?)\b|<=\s*(\$)?\s*(\d+(?:\.\d+)?)\b|(\$\s*)(\d+(?:\.\d+)?)\s*(?:or\s+less|or\s+under|max)\b/gi,
    '<='
  )
  pushBoundMatches(
    /(?<!\bno\s+)\b(?:over|above|more\s+than|greater\s+than)\s*(\$)?\s*(\d+(?:\.\d+)?)\b|(?<![><=])>\s*(\$)?\s*(\d+(?:\.\d+)?)\b/gi,
    '>'
  )
  pushBoundMatches(
    /\b(?:at\s+least|min(?:imum)?(?:\s+budget)?(?:\s+is|\s+of)?|no\s+less\s+than)\s*(\$)?\s*(\d+(?:\.\d+)?)\b|>=\s*(\$)?\s*(\d+(?:\.\d+)?)\b|(\$\s*)(\d+(?:\.\d+)?)\s*(?:or\s+more|or\s+above|min)\b/gi,
    '>='
  )

  for (const bm of q.matchAll(/\bbetween\s*(\$)?\s*(\d+(?:\.\d+)?)\s*(?:and|to|-)\s*(\$)?\s*(\d+(?:\.\d+)?)\b/gi)) {
    const hasDollar = Boolean(bm[1] || bm[3]) || /\b(?:price|cost|budget|quote|dollar|usd)\b/i.test(q)
    const entry = { op: 'between', min: Number(bm[2]), max: Number(bm[4]), hasDollar: Boolean(bm[1] || bm[3]) }
    ;(hasDollar ? priceBounds : genericBounds).push(entry)
  }

  if (/\b(?:cheapest|lowest\s+(?:price|cost)|least\s+expensive|(?:price|cost)\s+as\s+low\s+as\s+possible)\b/i.test(q)) {
    superlatives.push('min_price')
  }
  if (/\b(?:most\s+expensive|highest\s+(?:price|cost)|priciest)\b/i.test(q)) {
    superlatives.push('max_price')
  }
  if (/\b(?:fastest|quickest|shortest|smallest|lowest)\b/i.test(q) && superlatives.length === 0) {
    superlatives.push('min_val')
  }
  if (/\b(?:slowest|longest|largest|biggest|highest)\b/i.test(q) && superlatives.length === 0) {
    superlatives.push('max_val')
  }

  const dayNames = Object.keys(DAY_ORDER).join('|')
  const dayPatterns = [
    [`\\b(?:no\\s+later\\s+than|by|on\\s+or\\s+before|until|through)\\s+(${dayNames})\\b`, '<='],
    [`(?<!\\bno\\s+)\\b(?:before|earlier\\s+than)\\s+(${dayNames})\\b`, '<'],
    [`\\b(?:no\\s+earlier\\s+than|on\\s+or\\s+after|starting|from)\\s+(${dayNames})\\b`, '>='],
    [`(?<!\\bno\\s+)\\b(?:after|later\\s+than)\\s+(${dayNames})\\b`, '>']
  ]
  for (const [pattern, op] of dayPatterns) {
    for (const m of q.matchAll(new RegExp(pattern, 'gi'))) {
      const dayNum = DAY_ORDER[m[1].toLowerCase()]
      if (dayNum) dayBounds.push({ op, day: dayNum })
    }
  }

  let exactQty = null
  if (!priceBounds.length && !/\b(?:pm|am|min|minute|minutes|hour|hours|mm|f\/\d|day|days)\b/i.test(q)) {
    const qtyMatch = q.match(
      /\b(?:need|get|order|want|take|make\s+(?:it|that)|change\s+(?:it|that)\s+to|switch\s+to|give\s+me)\s+(?:a\s+)?((?:two|three|four|five|six|seven|eight|nine|ten)\s+dozen|half\s+(?:a\s+)?dozen|dozen|pair(?:\s+of)?|couple(?:\s+of)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|\d+)\b/i
    )
    if (qtyMatch) {
      exactQty = parseSpokenNumber(qtyMatch[1])
    }
  }

  return { priceBounds, genericBounds, superlatives, dayBounds, exactQty }
}

/**
 * Detect explicit self-contradiction or impossible numeric bounds in query.
 */
export function detectSelfContradiction(query) {
  const norm = normalizeText(query)
  const focus = splitCorrectionFocus(query)
  const active = focus.hasCorrection ? focus.postText : norm

  const defNot = norm.match(/\bdefinitely\s+not\s+([a-z0-9-]+)\b/i)
  if (
    defNot &&
    new RegExp(`\\b(?:must\\s+be|has\\s+to\\s+be|only|definitely)\\s+${escapeRegex(defNot[1])}\\b`, 'i').test(active) &&
    !/\bdefinitely\s+not\b/i.test(active)
  ) {
    return { code: 'CONTRADICTION', reason: `Contradiction "${defNot[1]}"` }
  }

  const neitherMatch = active.match(/\bneither\s+([a-z0-9\s-]+?)\s+nor\s+([a-z0-9\s-]+?)(?:[.;,!?]|$)/i)
  if (
    neitherMatch &&
    !/\b(?:give\s+me|pick|select|choose|instead|go\s+with|want\s+(?:the|a)\s+[a-z0-9]+)\b/i.test(
      active.replace(neitherMatch[0], '')
    )
  ) {
    return { code: 'CONTRADICTION', reason: 'Neither/nor' }
  }

  const directMatch =
    active.match(/\b([a-z0-9-]{2,})\s+and\s+not\s+\1\b/i) ||
    active.match(/\bnot\s+([a-z0-9-]{2,})\s+and\s+(?:also\s+)?\1\b/i)
  if (directMatch) {
    return { code: 'CONTRADICTION', reason: `Contradiction "${directMatch[1]}"` }
  }

  const hasTransition = /\b(?:from\s+[a-z0-9-]+\s+to\s+[a-z0-9-]+|instead\s+of|rather\s+than|replace\s+[a-z0-9-]+\s+with|change\s+[a-z0-9-]+\s+to|switch\s+(?:from\s+)?[a-z0-9-]+\s+to)\b/i.test(active)
  for (const [termA, termB] of OPPOSING_PAIRS) {
    if (
      new RegExp(`\\b${escapeRegex(termA)}\\b`, 'i').test(active) &&
      new RegExp(`\\b${escapeRegex(termB)}\\b`, 'i').test(active)
    ) {
      const negA = new RegExp(`\\b(?:not|no|never|don'?t|do\\s+not|avoid|skip|without|except)\\s+(?:be\\s+|the\\s+)?${escapeRegex(termA)}\\b`, 'i').test(active)
      const negB = new RegExp(`\\b(?:not|no|never|don'?t|do\\s+not|avoid|skip|without|except)\\s+(?:be\\s+|the\\s+)?${escapeRegex(termB)}\\b`, 'i').test(active)
      const explicitBoth = /\b(?:both\b[^.!?]*\band\b|at\s+the\s+same\s+time|simultaneously)\b/i.test(active)
      if (explicitBoth || (!negA && !negB && !hasTransition)) {
        return { code: 'CONTRADICTION', reason: `Opposing "${termA}" & "${termB}"` }
      }
    }
  }

  const { priceBounds, genericBounds } = parseNumericConstraints(query, active)
  for (const boundList of [priceBounds, genericBounds]) {
    let minUpper = Infinity
    let minUpperStrict = false
    let maxLower = -Infinity
    let maxLowerStrict = false
    for (const bound of boundList) {
      if (bound.op === 'between') {
        if (bound.min > bound.max) {
          return { code: 'CONTRADICTION', reason: `Range ${bound.min}..${bound.max}` }
        }
        if (bound.min > maxLower) {
          maxLower = bound.min
          maxLowerStrict = false
        }
        if (bound.max < minUpper) {
          minUpper = bound.max
          minUpperStrict = false
        }
      } else if (bound.op === '<' || bound.op === '<=') {
        if (bound.val < minUpper || (bound.val === minUpper && bound.op === '<')) {
          minUpper = bound.val
          minUpperStrict = bound.op === '<'
        }
      } else if (bound.op === '>' || bound.op === '>=') {
        if (bound.val > maxLower || (bound.val === maxLower && bound.op === '>')) {
          maxLower = bound.val
          maxLowerStrict = bound.op === '>'
        }
      }
    }
    if (maxLower > minUpper || (maxLower === minUpper && (maxLowerStrict || minUpperStrict))) {
      return { code: 'CONTRADICTION', reason: 'Impossible bounds' }
    }
  }

  return null
}

export function detectSemanticContradiction(query) {
  const lower = String(query || '').toLowerCase().replace(/[’]/g, "'")
  if (/\bneither\b.+\bnor\b/i.test(lower)) return 'Negated multiple options'
  if (/\b(?:either\b.+\bor\b|both\b.+\band\b)/i.test(lower) && !/\b(?:instead|actually|not|except)\b/i.test(lower)) {
    return 'Alternative/multiple options'
  }
  const direct = lower.match(/\b([a-z]{3,})\b[^,;.!?]{0,30}\b(?:not|never|don't|do not)\s+\1\b/i)
  if (direct) return `Contradictory "${direct[1]}"`

  if (!/\b(?:don't|do not|dont|not|never|avoid|instead|rather than|actually|scratch that|i meant|wait|forget|ignore)\b/i.test(lower)) {
    for (const [termA, termB] of SEMANTIC_OPPOSITES) {
      if (
        new RegExp(`\\b${escapeRegex(termA)}\\b[^,;.!?]*\\b(?:and|or)\\b[^,;.!?]*\\b${escapeRegex(termB)}\\b`, 'i').test(lower) ||
        new RegExp(`\\b${escapeRegex(termB)}\\b[^,;.!?]*\\b(?:and|or)\\b[^,;.!?]*\\b${escapeRegex(termA)}\\b`, 'i').test(lower)
      ) {
        return `Opposing "${termA}" & "${termB}"`
      }
    }
  }

  return detectSelfContradiction(query)?.reason || null
}

/**
 * Extract banned terms/clauses and detect pure-negation / abort intent.
 */
export function analyzeNegationAndExclusions(query, options) {
  const norm = normalizeText(query)
  const focus = splitCorrectionFocus(query)

  if (
    (ABORT_PHRASES_RE.test(norm) &&
      (!focus.hasCorrection || ABORT_PHRASES_RE.test(focus.postText) || /\bnever\s*mind\s*,\s*don'?t\b/i.test(norm))) ||
    /^(?:never\s*mind|nevermind|forget\s+it|cancel\s+it|stop\s+it|nothing)[.!?]*$/i.test(norm)
  ) {
    return {
      isPureNegation: true,
      allBanned: false,
      reason: 'Abort / pure negation',
      bannedClauses: [],
      bannedIdx: new Set(),
      focus
    }
  }

  const bannedClauses = []
  if (focus.hasCorrection && focus.preText) {
    const postTokens = stemmedTokenSet(focus.postText)
    const preUnique = contentTokens(focus.preText).filter(
      token => !postTokens.has(token) && !postTokens.has(stemWord(token))
    )
    if (preUnique.length > 0) {
      bannedClauses.push({ text: preUnique.join(' '), fromRetraction: true })
    }
  }

  const scanTarget = focus.hasCorrection ? focus.postText : norm
  const isQuestion = /\?\s*$/.test(scanTarget)
  const negPattern = /\b(?:do\s+not|don'?t|never|avoid|skip|without|excluding|other\s+than|except(?:\s+for)?|rule\s+out|not|no)\s+([^,.;!?—]+?)(?=(?:\s+(?:and\s+(?:no|not|avoid|skip|don'?t|do\s+not|never|excluding)|or|please|instead|go\s+with|make\s+it)\b|[,.;!?—]|$))/gi

  for (const negMatch of scanTarget.matchAll(negPattern)) {
    const marker = negMatch[0].slice(0, negMatch[0].length - negMatch[1].length).trim().toLowerCase()
    const phrase = negMatch[1].trim()
    const beforeMarker = scanTarget.slice(0, negMatch.index)

    if (
      (marker === 'not' && /\b(?:did|was|were|is|are|am|has|have|had|would|could|should|will|can|may|might)\s*$/i.test(beforeMarker)) ||
      (/^(?:don'?t|do not)$/.test(marker) &&
        /\b(?:i|we|they|people|you|he|she)\s+(?:just\s+|really\s+|also\s+)?$/i.test(beforeMarker) &&
        !/^(?:want|need|include|pick|book|use|give|show|take|select)\b/i.test(phrase)) ||
      (isQuestion && marker === 'no' && negMatch.index === 0) ||
      /^(?:later\s+than|more\s+than|less\s+than|earlier\s+than|one\s+talks)\b/i.test(phrase)
    ) {
      continue
    }
    if (phrase) {
      bannedClauses.push({ text: phrase, fromRetraction: false, marker, index: negMatch.index })
    }
  }

  const exceptListMatch = scanTarget.match(/\b(?:anything\s+except|everything\s+except|all\s+except|excluding|other\s+than|rule\s+out|except(?:\s+for)?)\s+([^.!?—]+)/i)
  if (exceptListMatch) {
    const cleanedList = exceptListMatch[1].replace(/\btake\s+whatever\s+is\s+left\b/i, '')
    for (const part of cleanedList.split(/,|\bor\b|\band\b/i)) {
      if (part.trim().length >= 2) {
        bannedClauses.push({ text: part.trim(), fromRetraction: false, marker: 'except' })
      }
    }
  }

  const explicitBans = bannedClauses.filter(clause => !clause.fromRetraction)
  const bannedIdx = new Set()

  if (explicitBans.length > 0 && !isQuestion) {
    for (let i = 0; i < options.length; i++) {
      const optNorm = normalizeText(options[i])
      const optTokens = stemmedTokenSet(options[i])
      for (const ban of explicitBans) {
        const rawTokens = contentTokens(ban.text)
        if (rawTokens.length === 0) continue
        const nonGeneric = rawTokens.filter(token => !GENERIC_CONTAINER_WORDS.has(token))
        const banTokens = nonGeneric.length > 0 ? nonGeneric : rawTokens
        if (
          new RegExp(`\\b(?:no|not|never|don'?t|do\\s+not|didn'?t|would\\s+not|without)\\b[^.!?,;]{0,24}\\b${escapeRegex(banTokens[0])}\\b`, 'i').test(optNorm)
        ) {
          continue
        }
        const banNorm = normalizeText(ban.text)
        const hits = banTokens.filter(bt => optTokens.has(bt) || optTokens.has(stemWord(bt))).length
        if (
          (banNorm.length >= 2 && new RegExp(`\\b${escapeRegex(banNorm)}\\b`, 'i').test(optNorm)) ||
          (banNorm.length >= 5 && optNorm.includes(banNorm)) ||
          (banTokens.length === 1 && hits === 1) ||
          (banTokens.length >= 2 && hits / banTokens.length >= 0.75)
        ) {
          bannedIdx.add(i)
        }
      }
    }
  }

  const stripped = scanTarget
    .replace(negPattern, ' ')
    .replace(/\b(?:please|just|right\s+now|at\s+all|whatever\s+you\s+do)\b/gi, ' ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()

  const hasPositiveCue =
    POSITIVE_CUES_RE.test(scanTarget) ||
    /\b(?:i\s+need|i\s+want|looking\s+for|find\s+a|show\s+me|give\s+me)\b/i.test(scanTarget)

  const isEliminationSelector =
    /\b(?:anything\s+except|everything\s+except|all\s+except|take\s+whatever\s+is\s+left)\b/i.test(scanTarget) ||
    (explicitBans.length >= 2 && options.length >= 2 && options.length - bannedIdx.size === 1)

  const isPureNegation =
    !isQuestion &&
    !focus.hasCorrection &&
    explicitBans.length >= 1 &&
    !hasPositiveCue &&
    !isEliminationSelector &&
    contentTokens(stripped).length === 0

  return {
    isPureNegation,
    allBanned: explicitBans.length > 0 && bannedIdx.size >= options.length,
    reason: isPureNegation ? 'Pure negation' : null,
    bannedClauses,
    bannedIdx,
    focus
  }
}

function parseOptionValues(option) {
  const normalized = normalizeText(option)
  const prices = []
  const days = []
  const nums = []

  for (const m of normalized.matchAll(/\$\s*(\d+(?:\.\d+)?)/g)) {
    prices.push(Number(m[1]))
  }
  for (const m of normalized.matchAll(/\b(mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/gi)) {
    const day = DAY_ORDER[m[1].toLowerCase()]
    if (day) days.push(day)
  }
  const leadingMatch = normalized.match(/^(\d+)\s+[a-z]/i)
  for (const m of normalized.matchAll(/(?<![a-z/])\b(\d+(?:\.\d+)?)\b(?!(?:mm|pm|am)\b)/gi)) {
    nums.push(Number(m[1]))
  }

  return {
    prices,
    days,
    leadingQty: leadingMatch ? Number(leadingMatch[1]) : null,
    nums
  }
}

function satisfiesComparison(val, op, target) {
  if (op === '<') return val < target
  if (op === '<=') return val <= target
  if (op === '>') return val > target
  if (op === '>=') return val >= target
  return true
}

/**
 * Compute deterministic eliminated option indices from numeric, price, day, quantity, and superlative bounds.
 */
export function computeEliminatedMask(query, options, negAnalysis) {
  const eliminated = new Set(negAnalysis?.bannedIdx || [])
  const focusText = negAnalysis?.focus?.hasCorrection ? negAnalysis.focus.postText : query
  const constraints = parseNumericConstraints(query, focusText)
  const optionValues = options.map(parseOptionValues)
  const hasAnyPrices = optionValues.some(v => v.prices.length > 0)

  if (hasAnyPrices && constraints.priceBounds.length > 0) {
    for (let i = 0; i < options.length; i++) {
      if (optionValues[i].prices.length === 0) continue
      const price = optionValues[i].prices[0]
      for (const bound of constraints.priceBounds) {
        const failed =
          bound.op === 'between'
            ? price < bound.min || price > bound.max
            : !satisfiesComparison(price, bound.op, bound.val)
        if (failed) eliminated.add(i)
      }
    }
  }

  if (!hasAnyPrices && optionValues.some(v => v.nums.length > 0) && constraints.genericBounds.length > 0) {
    for (let i = 0; i < options.length; i++) {
      if (optionValues[i].nums.length === 0) continue
      const value = optionValues[i].nums[0]
      for (const bound of constraints.genericBounds) {
        const failed =
          bound.op === 'between'
            ? value < bound.min || value > bound.max
            : !satisfiesComparison(value, bound.op, bound.val)
        if (failed) eliminated.add(i)
      }
    }
  }

  if (optionValues.some(v => v.days.length > 0) && constraints.dayBounds.length > 0) {
    for (let i = 0; i < options.length; i++) {
      if (optionValues[i].days.length === 0) continue
      const day = optionValues[i].days[0]
      for (const bound of constraints.dayBounds) {
        if (!satisfiesComparison(day, bound.op, bound.day)) eliminated.add(i)
      }
    }
  }

  if (
    constraints.exactQty !== null &&
    optionValues.filter(v => v.leadingQty !== null).length >= Math.max(2, options.length >> 1) &&
    optionValues.some(v => v.leadingQty === constraints.exactQty)
  ) {
    for (let i = 0; i < options.length; i++) {
      if (optionValues[i].leadingQty !== null && optionValues[i].leadingQty !== constraints.exactQty) {
        eliminated.add(i)
      }
    }
  }

  if (constraints.superlatives.length > 0) {
    const survivingPrices = []
    const survivingNums = []
    for (let i = 0; i < options.length; i++) {
      if (eliminated.has(i)) continue
      if (optionValues[i].prices.length > 0) survivingPrices.push({ i, v: optionValues[i].prices[0] })
      else if (optionValues[i].nums.length > 0) survivingNums.push({ i, v: optionValues[i].nums[0] })
    }
    for (const sup of constraints.superlatives) {
      const candidates = sup === 'min_price' || sup === 'max_price' ? survivingPrices : survivingNums
      if (candidates.length >= 2) {
        const targetVal = sup.startsWith('min')
          ? Math.min(...candidates.map(x => x.v))
          : Math.max(...candidates.map(x => x.v))
        for (const entry of candidates) {
          if (entry.v !== targetVal) eliminated.add(entry.i)
        }
      }
    }
  }

  return { eliminated, constraints }
}

/**
 * Compute top-2 margin and normalized Shannon entropy over option probabilities.
 */
export function computeEntropyStats(probs) {
  const count = probs.length
  const sorted = [...probs].sort((a, b) => b - a)
  const margin = Number(((sorted[0] ?? 0) - (sorted[1] ?? 0)).toFixed(5))
  const total = probs.reduce((a, b) => a + b, 0)
  if (count <= 1 || total <= 1e-9) {
    return { margin, entropy: 0 }
  }
  let entropySum = 0
  for (const prob of probs) {
    const q = prob / total
    if (q > 1e-9) entropySum -= q * Math.log(q)
  }
  const normalizedEntropy = Math.max(0, Math.min(1, entropySum / Math.log(count)))
  return { margin, entropy: Number(normalizedEntropy.toFixed(5)) }
}

/**
 * Pure, composable neuro-symbolic guard pipeline wrapping raw scorer outputs.
 */
export function applyNeuroSymbolicGuards({ query, options, rawRunFn, cfg = {} }) {
  if (!Array.isArray(options) || options.length < 1 || options.length > 32) {
    throw TypeError('Pass 1..32 options')
  }

  const enableGuards = cfg.enableGuards !== false
  const disabledSet = new Set(Array.isArray(cfg.disabled) ? cfg.disabled : [])
  const reverseAvg = Boolean(cfg.reverseAvg)
  const escalateBelow = typeof cfg.escalateBelow === 'number' ? cfg.escalateBelow : 0
  const clarifyMargin = typeof cfg.clarifyMargin === 'number' ? cfg.clarifyMargin : 0.06
  const clarifyEntropy = typeof cfg.clarifyEntropy === 'number' ? cfg.clarifyEntropy : 0.85
  const minTieSecondProb = typeof cfg.minTieSecondProb === 'number' ? cfg.minTieSecondProb : 0.22
  const nliContradictThresh = typeof cfg.nliContradictThresh === 'number' ? cfg.nliContradictThresh : 0.72
  const guardTriggers = []

  const contradiction = enableGuards ? detectSelfContradiction(query) : null
  const negAnalysis = enableGuards
    ? analyzeNegationAndExclusions(query, options)
    : {
        isPureNegation: false,
        allBanned: false,
        bannedIdx: new Set(),
        bannedClauses: [],
        focus: { hasCorrection: false, effectiveQuery: query }
      }

  const neuralQuery = enableGuards && negAnalysis.focus?.hasCorrection ? negAnalysis.focus.effectiveQuery : query
  if (enableGuards && negAnalysis.focus?.hasCorrection) {
    guardTriggers.push('RETRACTION_FOCUS')
  }

  const rawResult = rawRunFn(neuralQuery, options, cfg)
  let probs = [...rawResult.probs]
  let pNone = rawResult.pNone
  let fpLast = rawResult.fpLast
  let nli = rawResult.nli
    ? rawResult.nli.map(x => ({ ...x }))
    : options.map(() => ({ entail: 0, neutral: 1, contradict: 0 }))

  if (reverseAvg && options.length > 1) {
    const revResult = rawRunFn(neuralQuery, [...options].reverse(), cfg)
    const revProbs = [...revResult.probs].reverse()
    probs = probs.map((p, i) => 0.5 * (p + revProbs[i]))
    pNone = 0.5 * (pNone + revResult.pNone)
    fpLast = 0.5 * (fpLast + revResult.fpLast)
    if (revResult.nli) {
      const revNli = [...revResult.nli].reverse()
      nli = nli.map((x, i) => ({
        entail: 0.5 * (x.entail + revNli[i].entail),
        neutral: 0.5 * (x.neutral + revNli[i].neutral),
        contradict: 0.5 * (x.contradict + revNli[i].contradict)
      }))
    }
  }

  const buildMeta = (probVec, pn, route) => {
    const { margin, entropy } = computeEntropyStats(probVec)
    const ranked = options
      .map((label, index) => ({
        index,
        value: label,
        label,
        score: Number(probVec[index].toFixed(5))
      }))
      .sort((a, b) => b.score - a.score)

    return {
      confidence: Number(Math.max(ranked[0]?.score ?? 0, pn).toFixed(5)),
      pNone: Number(pn.toFixed(5)),
      margin,
      entropy,
      route,
      loopsRun: rawResult.loopsRun ?? 0,
      fpResidual: Number((fpLast ?? 0).toFixed(5)),
      fpHistory: (rawResult.fpHistory || []).map(v => Number(v.toFixed(5))),
      nli: nli.map(x => ({
        entail: Number(x.entail.toFixed(4)),
        neutral: Number(x.neutral.toFixed(4)),
        contradict: Number(x.contradict.toFixed(4))
      })),
      ranked,
      candidates: ranked.slice(0, 4),
      guardTriggers
    }
  }

  const makeOutcome = (status, index, value, blocked, issues, question, route = 'act', pVec = probs, pn = pNone) => ({
    status,
    index,
    value,
    blocked,
    issues,
    question,
    ...buildMeta(pVec, pn, route)
  })

  const makeClarify = (code, reason, question, route = 'clarify', pVec = probs, pn = pNone) =>
    makeOutcome('unknown', null, null, null, [{ code, reason }], question, route, pVec, pn)

  if (contradiction) {
    guardTriggers.push('SELF_CONTRADICTION')
    return makeOutcome('unknown', null, null, null, [contradiction], 'Conflicting requirements.', 'clarify')
  }

  if (negAnalysis.isPureNegation) {
    guardTriggers.push('PURE_NEGATION')
    return makeClarify('PURE_NEGATION', negAnalysis.reason || 'Pure negation', 'State what to do instead.')
  }

  let survivingCount = options.length
  if (enableGuards && options.length >= 2) {
    const { eliminated } = computeEliminatedMask(query, options, negAnalysis)
    if (eliminated.size > 0) {
      if (negAnalysis.bannedIdx.size > 0) guardTriggers.push('BANNED_PRUNE')
      if (eliminated.size > negAnalysis.bannedIdx.size) guardTriggers.push('NUMERIC_PRUNE')

      const maskedProbs = probs.map((p, i) => (eliminated.has(i) ? 0 : p))
      const survSum = maskedProbs.reduce((a, b) => a + b, 0)
      survivingCount = options.length - eliminated.size

      if (survivingCount === 0) {
        guardTriggers.push('IMPOSSIBLE_CONSTRAINT')
        const code = negAnalysis.allBanned ? 'BANNED_MATCH' : 'IMPOSSIBLE_CONSTRAINT'
        return makeClarify(code, 'No option satisfies constraints', 'None satisfy constraints.', 'clarify', maskedProbs, 1)
      }

      const denom = survSum + pNone
      if (denom > 1e-9) {
        probs = maskedProbs.map(p => p / denom)
        pNone /= denom
      }
    }
  }

  let bestIdx = -1
  let bestP = pNone
  for (let i = 0; i < probs.length; i++) {
    if (probs[i] > bestP) {
      bestP = probs[i]
      bestIdx = i
    }
  }

  if (enableGuards && bestIdx !== -1 && nli[bestIdx]?.contradict >= nliContradictThresh && nli[bestIdx].entail < 0.25) {
    guardTriggers.push('NLI_CONTRADICTION')
    return makeClarify('NLI_CONTRADICTION', 'Top option contradicted', 'Clarify.')
  }

  const { margin, entropy } = computeEntropyStats(probs)
  const secondProb = [...probs].sort((a, b) => b - a)[1] ?? 0
  if (
    enableGuards &&
    bestIdx !== -1 &&
    survivingCount >= 2 &&
    secondProb >= minTieSecondProb &&
    (margin < clarifyMargin || entropy > clarifyEntropy)
  ) {
    guardTriggers.push('TIE_MARGIN')
    return makeClarify('AMBIGUOUS_TIE', `Tie (${margin.toFixed(3)})`, 'Which one?')
  }

  if (bestIdx === -1) {
    return makeClarify('ABSTAINED_NONE', 'NONE won', 'Clarify.')
  }

  if (escalateBelow > 0 && bestP < escalateBelow) {
    guardTriggers.push('ESCALATE_LOW_CONF')
    return makeOutcome(
      'escalate',
      null,
      null,
      null,
      [{ code: 'LOW_CONFIDENCE_ESCALATE', reason: 'Below escalateBelow' }],
      'Escalate.',
      'escalate'
    )
  }

  if (disabledSet.has(bestIdx)) {
    return makeOutcome(
      'unavailable',
      null,
      null,
      bestIdx,
      [{ code: 'OPTION_UNAVAILABLE', reason: `"${options[bestIdx]}" disabled` }],
      `"${options[bestIdx]}" disabled.`
    )
  }

  return makeOutcome('resolved', bestIdx, options[bestIdx], null, [], null)
}

// A high similarity score can still describe the opposite operation. Check
// explicit constraints against the winning command, never pick the runner-up.
export function asksAboutAction(text) {
  return /^(?:please[, ]+)?(?:how (?:do|can|would|should) (?:i|we)|how to|what|which|who|where|when|why|has|have|do i|do we|explain|show me how|help me (?:understand|learn)|should i|did i|am i|is|are|does|(?:will|would|could|can)\s+(?!you\b|i (?:have|get)\b)\w+|if i)\b/i.test(text.trim())
}

export function intentConflict(text, label, questions) {
  const q = splitCorrectionFocus(text).effectiveQuery.toLowerCase().replace(/’/g, "'")
  const action = q.split(/\bso (?:that )?i (?:don't|can|won't)\b/)[0]
  const target = label.toLowerCase().replace(/[_-]/g, ' ')
  const terms = s => new Set(s.match(/[a-z0-9]+/g))
  const input = terms(q.replace(/\b(?:on|off) (?:this|the) (?:call|meeting)\b/g, '')), output = terms(target)
  // A command ID alone cannot encode an extra action, schedule or argument.
  if (!questions && (/\b(?:then|and (?:turn|drop|hit|mark|send|open|close|start|stop|flip|delete|move|mute|export|save|leave))\b/.test(q) ||
    /\b(?:next (?:week|month|\w+day)|at the end of|permanently|saying|auto-|\d+x\b)|\S+@\S+|(?:^|\s)['"][^'"]+['"]/.test(q) ||
    ['toggle','pause'].some(w => input.has(w) && !output.has(w)))) return true
  if (!questions && (asksAboutAction(q) || /\b(?:shortcut|tutorial|instructions|yesterday|tomorrow|before joining|next time|later today)\b/.test(q)) &&
      !/^(how|what|why|when|where|help|explain)\b/.test(target)) return true
  if (/^(?:no|stop|wait)[,!]|^no |\b(?:never mind|nevermind|do not|don't|dont|never|not working|isn't working|cancel that|forget (?:it|about)|do nothing|changed my mind|leave .* alone|without)\b/.test(action) ||
      (/\bcancel\b/.test(q) && !output.has('cancel'))) return true
  if (/\b(?:or|and then)\b/.test(q) && !output.has('or')) return true
  if (input.has('undo') && !output.has('undo')) return true
  if (input.has('unlock') && !output.has('unlock') && !questions) return true
  if (output.has('delete') && /\b(?:hide|archive|move|keep|save)\b/.test(q) &&
      !/\b(?:trash|bin|delete|deleted)\b/.test(q)) return true
  if (output.has('open') && /\b(?:send|write|type|direct message|post|save|delete|erase|hide|dismiss)\b/.test(q)) return true
  if (output.has('start') && /\b(?:done|finish(?:ed)?|quit|take .* off)\b/.test(q)) return true
  if ((output.has('unread') || output.has('flag')) && /\b(?:off|remove|clear)\b/.test(q)) return true
  if (/\b(?:camera|microphone|sharing)\b/.test(target) && /\b(?!it|let|that|what)\w+'s\b/.test(q)) return true
  if (/\b(?:another|other|previous) (?:open )?(?:document|file|project|window)\b/.test(q) && !output.has('other')) return true
  // A command on one item must not silently expand to a whole collection.
  if (!output.has('all') && /\b(?:layers?|selection|selected|email|message|export)\b/.test(target) &&
      /\b(?:(?:all (?:the )?|every )(?:(?:hidden|visible|my|other|selected) )?(?:objects?|layers?|items?|groups?|messages?|emails?|artboards?)|(?:entire|whole) (?:document|file|project)|unselected)\b/.test(q)) return true
  if ((output.has('selection') || output.has('email')) && /\b(?:delete|remove|erase)\b/.test(target) &&
      /\b(?:shadow|border|fill|background|outline|mask|attachment)\b/.test(q)) return true
  if (output.has('off') && /\b(?:unhide|enable|activate)\b/.test(q) ||
      output.has('on') && /\b(?:hide|disable|deactivate)\b/.test(q)) return true
  if (output.has('mute') && /\boff mute\b/.test(q)) return true
  if (output.has('unmute') && /\b(?:on mute|nobody|silence|quiet|off my mic)\b/.test(q)) return true
  if (/\b(?:mute|unmute|microphone|camera)\b/.test(target) &&
      /\b(?:everyone|everybody|them|others|all participants|other participants|their|his|her)\b/.test(q) &&
      !/\b(?:me|my|myself)\b/.test(q) && !/\b(?:everyone|all|participant)\b/.test(target)) return true
  const formats = /\b(?:png|svg|jpe?g|pdf|webp|gif|tiff?|bmp|eps|psd|csv|json|xlsx?|docx?|mp[34]|wav|zip|heic)\b/g
  const files = target.match(formats)
  if (files && (q.match(formats) || []).some(f => !files.includes(f))) return true
  if (/\b(?:rotate|turn|spin)\b/.test(target)) {
    if (output.has('clockwise') && !/\b(?:clockwise|cw|right)\b/.test(q)) return true
    const angle = q.match(/\b(\d+)\s*(?:°|deg|clockwise|counterclockwise)/)
    if (angle && /\d/.test(target) && !output.has(angle[1])) return true
    if (output.has('clockwise') && /\b(?:counter[- ]?clockwise|anti[- ]?clockwise|ccw|left)\b/.test(q)) return true
  }
  if (output.has('left') && /\b(?:right|center|centre)\b/.test(q.replace(/right now/g,''))) return true
  if (output.has('right') && input.has('left')) return true
  if (output.has('distribute') && /\bhorizontal/.test(target) && !/\b(?:horizontal\w*|across|row|left|right|side)\b/.test(q)) return true
  if (/\bhorizontal/.test(target) && /\bvertical/.test(q) || /\bvertical/.test(target) && /\bhorizontal/.test(q)) return true
  if (output.has('reply') && !output.has('all') && /\b(?:everyone|everybody|all recipients|reply all)\b/.test(q)) return true
  if (output.has('reply') && output.has('all') && /\b(only|just|private|alone)\b/.test(q)) return true
  if (output.has('group') && input.has('ungroup')) return true
  if (output.has('ungroup') && /^group\b/.test(q)) return true
  return [...SEMANTIC_OPPOSITES, ['on','off'], ['start','end'], ['align','distribute'], ['front','back'], ['read','unread']].some(
    ([a,b]) => {
      if (a === 'mute' && /\boff mute\b/.test(q)) return false
      return (input.has(a) && output.has(b) && !output.has(a)) ||
               (input.has(b) && output.has(a) && !output.has(b))
    })
}
