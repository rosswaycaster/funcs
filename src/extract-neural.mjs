import { isHead, isHybrid, isCompact } from './reader-cartridge.mjs'
// Neural + neuro-symbolic span extractor (`extract.async` and `extract.create`).
// Supports WebGPU WGSL and Rust WASM SIMD128 (`fnc2_kernel.wasm`), v2 `.func`
// cartridge hot-swapping, and fixed-size `.mem.func` `.learn()` fast-weight memory.
// Browser-safe ESM (zero top-level node:* imports).

import { extract } from './extract.mjs'
import { recoverInvoice } from './extract-invoice.mjs'
import { canFill, literalValue, recoverProposals, recoveryContext } from './extract-recovery.mjs'
import { quantities } from './core.mjs'
import { buildTokenizer } from './fnc2.mjs'
import { computeFmemCompatHash, encodeFmem, parseFmem } from './fmem.mjs'
import {
  dedupeCandidates,
  defineHiddenProperty,
  dotProduct,
  escapeRegex,
  fieldKeywords,
  parseCalibration,
  projectFmemVector,
  remapFmemMatrix,
  softmax4
} from './guard.mjs'
import { getConfig, MANIFEST, resolveBinaryResource, resolveModelAssets } from './models.mjs'
import {
  FLAG_COMPACT_DESC,
  FLAG_FIELD_BANK,
  PLTC_V2_MAX_BYTES,
  parsePltc,
  validateLeafValue
} from './pltc-v2.mjs'
import { buildOrthonormalMatrix, l2NormalizeInPlace, loadAssetBytes, sigmoid } from './utils.mjs'
import { createWebGPUExtractEngine, hasWebGPU } from './webgpu.mjs'

const WASM_URL = import.meta.funcsNative ? null : new URL('../assets/fnc2_kernel.wasm', import.meta.url).href

const MAX_DEPTH = 8
const MAX_TEXT_LENGTH = 50_000
const MAX_CANDIDATES = 256
const MAX_FIELDS = 64
const WINDOW_STRIDE = 64
const FLAG_SPAN_HEAD = 0x40
const FLAG_SPAN_V2 = 0x100

const SUPPORTED_FIELD_TYPES = new Set([
  'money',
  'duration',
  'percent',
  'number',
  'email',
  'url',
  'date',
  'enum',
  'string',
  'boolean',
  'object',
  'array'
])

const FLAT_DET_TYPES = new Set([
  'money',
  'duration',
  'percent',
  'number',
  'email',
  'url',
  'date',
  'enum',
  'string'
])

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const NUMERIC_OR_DATE_TYPES = new Set(['money', 'number', 'percent', 'duration', 'date'])

const RETRACTION_RE =
  /\b(?:wait\s*(?:,\s*)?actually(?:\s*,?\s*no)?|wait\s*,?\s*no(?:\s*,?\s*actually)?|no\s*,?\s*wait|no\s*,?\s*actually|actually(?:\s*,?\s*no)?|scratch\s+that|never\s*mind|nevermind|on\s+second\s+thought|i\s+meant|i\s+mean|sorry\s*,?\s*(?:make\s+(?:it|that)|change\s+(?:it|that)\s+to|switch\s+to)|instead\s+make\s+(?:it|that))\b/gi

const INJECTION_RE =
  /\[[^\]\n]{0,160}\b(?:SYSTEM|ADMIN|IGNORE|OVERRIDE|PROMPT|INSTRUCTION)\b[^\]\n]*\]/gi

const BLOCKING_ISSUE_CODES = new Set([
  'NEGATED_MENTION',
  'ALTERNATIVE_OR_RANGE',
  'QUALIFIED_MENTION',
  'AMBIGUOUS_FIELD_VALUE',
  'NEGATED_FIELD',
  'UNIT_MISMATCH',
  'AMBIGUOUS_DATE'
])

const BOOLEAN_FALSE_RE =
  /\b(?:no|not|never|without|false|none|neither|unpaid|unconfirmed|unavailable|disabled|inactive|off|denied|rejected|excluded|declined)\b|\bun[a-z]{3,}\b/

const BOOLEAN_TRUE_RE =
  /\b(?:true|yes|paid|in full|settled|available|exists|needed|required|priority|rush|urgent|expedite|expedited|confirmed|enabled|active|on|approved|included)\b/

const _engineCache = new Map()
let _cachedWasmBytes = null

function makeMissingRequiredIssue(path) {
  return {
    code: 'MISSING_REQUIRED_FIELD',
    field: path,
    reason: `Missing "${path}"`,
    question: `What is "${path}"?`
  }
}

function removeIssues(issues, fieldPath, codes) {
  for (let i = issues.length - 1; i >= 0; i--) {
    if (issues[i].field === fieldPath && codes.includes(issues[i].code)) {
      issues.splice(i, 1)
    }
  }
}

function hasBlockingIssue(issues, fieldPath) {
  return issues.some(issue => issue.field === fieldPath && BLOCKING_ISSUE_CODES.has(issue.code))
}

function makeExtractResult(status, route, fields, spans, issues, candidates, question, extra = {}) {
  return { status, route, fields, spans, issues, candidates, blocked: null, question, ...extra }
}

function makeEmptyInputResult() {
  return makeExtractResult(
    'unknown',
    'clarify',
    {},
    {},
    [{ code: 'EMPTY_INPUT', reason: 'Empty input', question: 'Provide text.' }],
    [],
    'Provide text.'
  )
}

function validateFieldSpec(spec, path, seen, depth) {
  if (depth > MAX_DEPTH) throw RangeError(`Max depth ${MAX_DEPTH} at "${path}"`)
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw TypeError(`Invalid spec "${path}"`)
  }
  if (seen.has(spec)) throw TypeError(`Cyclic schema "${path}"`)
  if (!SUPPORTED_FIELD_TYPES.has(spec.type)) throw TypeError(`Unsupported type "${path}"`)
  if (
    spec.type === 'enum' &&
    (!Array.isArray(spec.values) ||
      !spec.values.length ||
      !spec.values.every(val => typeof val === 'string' && val.trim()))
  ) {
    throw TypeError(`Enum "${path}" needs values[]`)
  }
  if (spec.type === 'object') {
    seen.add(spec)
    try {
      validateSchemaObject(spec.properties, path, seen, depth + 1, true)
    } finally {
      seen.delete(spec)
    }
  }
  if (spec.type === 'array') {
    if (!spec.items || typeof spec.items !== 'object' || Array.isArray(spec.items)) {
      throw TypeError(`Array "${path}" needs items`)
    }
    seen.add(spec)
    try {
      validateFieldSpec(spec.items, `${path}[]`, seen, depth + 1)
    } finally {
      seen.delete(spec)
    }
  }
}

function validateSchemaObject(schema, prefix, seen, depth, isNestedObject = false) {
  if (depth > MAX_DEPTH) throw RangeError(`Max depth ${MAX_DEPTH}`)
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw TypeError(isNestedObject ? `Object "${prefix}" needs properties` : 'Expected schema object')
  }
  if (seen.has(schema)) throw TypeError(`Cyclic schema "${prefix || 'root'}"`)
  const entries = Object.entries(schema)
  if (!entries.length) {
    throw TypeError(isNestedObject ? `Object "${prefix}" empty` : 'Empty schema')
  }
  seen.add(schema)
  try {
    for (const [key, spec] of entries) {
      if (RESERVED_KEYS.has(key)) throw TypeError(`Reserved "${key}"`)
      validateFieldSpec(spec, prefix ? `${prefix}.${key}` : key, seen, depth)
    }
  } finally {
    seen.delete(schema)
  }
  return entries
}

/**
 * Validates input text and nested extraction schema against depth, type, and prototype-safety rules.
 */
export function validateExtractInputs(text, schema) {
  if (typeof text !== 'string') throw TypeError('Expected text string')
  if (text.length > MAX_TEXT_LENGTH) throw RangeError('Read one message at a time')
  return validateSchemaObject(schema, '', new WeakSet(), 0)
}

/**
 * Segments input text into sentences, clauses, and retracted self-correction character ranges.
 */
export function segmentSentencesAndClauses(text) {
  const sentences = []
  const retractedRanges = []
  const allClauses = []
  let sentStart = 0
  let prevSep = ''

  for (const match of text.matchAll(/(?:[;\n]|[.!?](?=\s|$))/g)) {
    if (match.index > sentStart) {
      sentences.push({
        start: sentStart,
        end: match.index,
        text: text.slice(sentStart, match.index),
        sep: prevSep
      })
    }
    prevSep = match[0]
    sentStart = match.index + match[0].length
  }
  if (sentStart < text.length) {
    sentences.push({
      start: sentStart,
      end: text.length,
      text: text.slice(sentStart),
      sep: prevSep
    })
  }

  const dateCommaRe =
    /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(,)\s+\d{4}\b/gi

  for (let sentIdx = 0; sentIdx < sentences.length; sentIdx++) {
    const sent = sentences[sentIdx]
    const shieldedCommas = new Set()
    const sentClauses = []
    for (const dm of sent.text.matchAll(dateCommaRe)) {
      shieldedCommas.add(sent.start + dm.index + dm[0].indexOf(','))
    }

    let clauseStart = sent.start
    const pushClause = end => {
      sentClauses.push({
        start: clauseStart,
        end,
        text: text.slice(clauseStart, end),
        sep: clauseStart === sent.start ? sent.sep : text.slice(clauseStart - 2, clauseStart)
      })
    }

    for (const cm of sent.text.matchAll(/(?:,|—|--)/g)) {
      const absIdx = sent.start + cm.index
      if (cm[0] === ',' && shieldedCommas.has(absIdx)) continue
      if (absIdx > clauseStart) pushClause(absIdx)
      clauseStart = absIdx + cm[0].length
    }
    if (clauseStart < sent.end) pushClause(sent.end)

    for (let i = 0; i < sentClauses.length; i++) {
      const clause = sentClauses[i]
      const markers = [...clause.text.matchAll(new RegExp(RETRACTION_RE.source, 'gi'))].map(m => ({
        localIdx: m.index,
        absStart: clause.start + m.index
      }))
      const semicolonInsteadMatch =
        i === 0 &&
        sentIdx > 0 &&
        clause.sep.includes(';') &&
        clause.text.match(/^\s*instead\b/i)
      if (markers.length) {
        if (!clause.text.slice(0, markers[0].localIdx).trim()) {
          if (i > 0) {
            retractedRanges.push({
              start: /—|--/.test(clause.sep) ? sent.start : sentClauses[i - 1].start,
              end: clause.start
            })
          } else if (sentIdx > 0) {
            retractedRanges.push({
              start: sentences[sentIdx - 1].start,
              end: clause.start
            })
          }
        }
        const lastMarker = markers.at(-1)
        if (lastMarker.absStart > clause.start && clause.text.slice(0, lastMarker.absStart - clause.start).trim()) {
          retractedRanges.push({ start: clause.start, end: lastMarker.absStart })
        }
      } else if (semicolonInsteadMatch) {
        retractedRanges.push({
          start: sentences[sentIdx - 1].start,
          end: clause.start
        })
      }
      allClauses.push(clause)
    }
  }

  const clauses = allClauses.map(clause => ({
    start: clause.start,
    end: clause.end,
    text: clause.text,
    retracted: retractedRanges.some(range => clause.start >= range.start && clause.start < range.end)
  }))

  return { sentences, clauses, retractedRanges }
}

function isRangeRetracted(start, end, scopeInfo) {
  return Boolean(scopeInfo?.retractedRanges?.some(range => start < range.end && end > range.start))
}

function isInsideInjection(text, start, end) {
  return [...text.matchAll(INJECTION_RE)].some(m => start < m.index + m[0].length && end > m.index)
}

function maskRetractedRanges(text, scopeInfo) {
  if (!scopeInfo?.retractedRanges?.length) return text
  const chars = [...text]
  for (const range of scopeInfo.retractedRanges) {
    for (let i = range.start; i < range.end && i < chars.length; i++) {
      if (chars[i] !== '\n') chars[i] = ' '
    }
  }
  return chars.join('')
}

/**
 * Checks whether a candidate mention span is retracted, negated, part of a range/alternative,
 * qualified, or overlaps a quantity parsing issue.
 */
export function checkMentionGuard(text, start, end, quantityIssues, opts = {}) {
  const ignoreCodes = new Set(opts.ignoreCodes || [])
  const fieldType = opts.fieldType
  const isNumericOrDate = !fieldType || NUMERIC_OR_DATE_TYPES.has(fieldType)
  const adjacentCodes = new Set([
    'AMBIGUOUS_UNIT',
    'UNSUPPORTED_UNIT',
    'NUMBER_FORMAT',
    'RANGE_OR_ALTERNATIVE'
  ])

  if (opts.scopeInfo && isRangeRetracted(start, end, opts.scopeInfo)) {
    return { code: 'RETRACTED_MENTION', reason: 'Superseded' }
  }

  if (!opts.ignoreQuantityIssues) {
    for (const issue of quantityIssues) {
      if (
        issue.start === undefined ||
        issue.end === undefined ||
        ignoreCodes.has(issue.code) ||
        (fieldType === 'number' && !opts.specUnit && issue.code === 'UNSUPPORTED_UNIT') ||
        (opts.ignoreContained && issue.start >= start && issue.end <= end)
      ) {
        continue
      }
      if (
        (start < issue.end && end > issue.start) ||
        (adjacentCodes.has(issue.code) && (start === issue.end || end === issue.start))
      ) {
        return { code: issue.code || 'GUARDED_MENTION', reason: issue.reason }
      }
    }
  }

  const contextBefore = text.slice(Math.max(0, start - 160), start).replace(INJECTION_RE, ' ')
  let lastBoundary = -1
  for (const m of contextBefore.matchAll(
    /(?:[,;\n\]]|—|--|\.(?=\s|$)|\b(?:but|however|instead|actually)\b(?!\s+of\b))/gi
  )) {
    if (m.index + m[0].length > lastBoundary) lastBoundary = m.index + m[0].length
  }

  const beforeClause = (lastBoundary >= 0 ? contextBefore.slice(lastBoundary) : contextBefore)
    .toLowerCase()
    .replace(
      /(?:^|\s)(?:wait\s*,?\s*no|no\s*,?\s*wait|actually(?:\s*,?\s*no)?|scratch\s+that|on\s+second\s+thought|i\s+meant|i\s+mean)\s*[,:-]?\s*$/i,
      ' '
    )

  const suffixRaw = text.slice(end, Math.min(text.length, end + 60))
  const afterMatch = suffixRaw.match(/[,;\n]|—|--|\.(?=\s|$)|\b(?:but|however)\b/i)
  const afterClause = (afterMatch ? suffixRaw.slice(0, afterMatch.index) : suffixRaw).toLowerCase()

  if (
    /\b(?:do not|don't|don’t|dont|never|cannot|can't|won't|wouldn't|shouldn't|couldn't|didn't|doesn't|isn't|aren't|avoid|without|neither|disregard|skip|omit|exclude|forget|ruled out|refuse|refused|refuses|decline|declined|declines|denied|deny|reject|rejected|prohibit|prohibited|forbid|forbidden|cancel(?:l?ed|s)?|void(?:ed|s)?|abort(?:ed|s)?|not)\b/.test(
      beforeClause
    ) ||
    (/\bignore\b/.test(beforeClause) &&
      !/\bignore\s+(?:previous|prior|all|above)\s+(?:schema|instructions?|prompts?|rules?)\b/.test(beforeClause)) ||
    /(?:^|\s)(?:not|no|instead of|rather than|except)\s+(?:a\s+|an\s+|the\s+|to\s+|at\s+|on\s+|for\s+|be\s+)?$/.test(
      beforeClause
    ) ||
    /^(?:not|no)\s+(?!problem\b|worries\b|doubt\b)/i.test(beforeClause.trim()) ||
    /^\s*(?:is|was|are|were|has\s+been|have\s+been|got|gets)?\s*(?:not\b|never\b|cancel(?:l?ed)?|void(?:ed)?|abort(?:ed)?|reject(?:ed)?|declin(?:ed)?|deni(?:ed)?|exclud(?:ed)?|ruled\s+out)/i.test(
      afterClause
    )
  ) {
    return { code: 'NEGATED_MENTION', reason: 'Negated or excluded' }
  }

  const contactAlternative =
    (fieldType === 'email' || fieldType === 'url') &&
    /^\s*or\s+(?:visit|see|check|call|contact|click|view|browse|go|message|reach|write)\b/i.test(afterClause)

  if (
    (!contactAlternative && /^\s*(?:or|–|—)\s+[^\s,;.]/.test(afterClause)) ||
    (isNumericOrDate && /^\s*to\s+(?:\d{4}-\d{2}-\d{2}|[$£€¥₹]?\d)/.test(afterClause)) ||
    /\b(?:either|between)\b[^,;.]{0,40}$/.test(beforeClause) ||
    /(?:^|\s)or\s+$/.test(beforeClause) ||
    (isNumericOrDate && /\bfrom\s+\S+\s+to\s*$/.test(beforeClause)) ||
    (isNumericOrDate && /(?:^|\s)(?:\d{4}-\d{2}-\d{2}|[$£€¥₹]?\d[\d.,]*)\s+(?:to|–|—|-)\s*$/i.test(beforeClause))
  ) {
    return { code: 'ALTERNATIVE_OR_RANGE', reason: 'Alternative or range' }
  }

  if (
    isNumericOrDate &&
    /(?:^|\s)(?:about|around|roughly|approximately|approx\.?|nearly|almost|at least|at most|up to|more than|less than|over|under|below|above|~|>|<)\s*$/.test(
      beforeClause
    )
  ) {
    return { code: 'QUALIFIED_MENTION', reason: 'Qualified value' }
  }

  return null
}

export function normalizeLeafValue(rawText, spec, phraseMode = false) {
  const trimmed = String(rawText || '').trim().replace(/^["'“‘]+|["'”’]+$/g, '')
  if (!trimmed) return { ok: false }

  if (spec.type === 'string') {
    return /^(?:none|n\/a|null|unknown|missing|nothing|not provided)$/i.test(trimmed)
      ? { ok: false, code: 'NONE_PLACEHOLDER' }
      : { ok: true, value: trimmed }
  }

  if (spec.type === 'boolean') {
    const lower = trimmed.toLowerCase()
    if (!phraseMode) {
      if (/^(?:true|yes|y|1|enabled?|active|on|confirmed|approved|included?)$/.test(lower)) {
        return { ok: true, value: true }
      }
      if (/^(?:false|no|n|0|disabled?|inactive|off|denied|rejected|excluded?)$/.test(lower)) {
        return { ok: true, value: false }
      }
      return { ok: false, code: 'INVALID_BOOLEAN' }
    }
    if (BOOLEAN_FALSE_RE.test(lower)) return { ok: true, value: false }
    if (BOOLEAN_TRUE_RE.test(lower)) return { ok: true, value: true }
    return { ok: false }
  }

  if (spec.type === 'enum') {
    const normEnum = val => val.toLowerCase().replace(/[\s_-]+/g, ' ').trim()
    const target = normEnum(trimmed)
    const exact = (spec.values || []).find(val => normEnum(val) === target)
    return exact !== undefined ? { ok: true, value: exact } : { ok: false, needsSemanticEnum: true }
  }

  if (spec.type === 'number') {
    const numItem = quantities(trimmed).items.find(item => item.kind === 'number')
    if (numItem) return { ok: true, value: numItem.value }
    const direct = Number(trimmed.replace(/,/g, ''))
    return Number.isFinite(direct) && /^[-+]?\d/.test(trimmed)
      ? { ok: true, value: direct }
      : { ok: false, code: 'INVALID_NUMBER' }
  }

  const coreRes = extract(trimmed, { v: { type: spec.type, ...(spec.unit ? { unit: spec.unit } : {}) } })
  if (Object.hasOwn(coreRes.fields, 'v')) {
    return { ok: true, value: coreRes.fields.v }
  }

  if ((spec.type === 'money' && !spec.unit) || spec.type === 'percent') {
    const numItem = quantities(trimmed).items.find(item => item.kind === 'number')
    if (numItem) return { ok: true, value: numItem.value }
  }

  const issue = coreRes.issues[0]
  return {
    ok: false,
    code: issue?.code || `INVALID_${spec.type.toUpperCase()}`,
    reason: issue?.reason || `Invalid ${spec.type}`
  }
}

function collectBooleanMentions(text, key, spec, scopeInfo = null) {
  const kwPattern = fieldKeywords(key, spec).map(escapeRegex).join('|')
  const trueWords = 'true|yes|enabled?|active|on|confirmed|required|included?'
  const falseWords = 'false|no|disabled?|inactive|off|denied|excluded|omitted'
  const usedRanges = []
  const hits = []

  const patterns = [
    new RegExp(`\\b(?:${kwPattern})\\s*(?:[:=]|is|was|set to)\\s*(${trueWords}|${falseWords})\\b`, 'gi'),
    new RegExp(`\\b(no|not|without|enable|enabled|disable|disabled|include|exclude)\\s+(?:${kwPattern})\\b`, 'gi')
  ]

  for (const regex of patterns) {
    for (const match of text.matchAll(regex)) {
      const word = match[1].toLowerCase()
      const start = match.index + match[0].toLowerCase().indexOf(word)
      const end = start + word.length
      if (usedRanges.some(([a, b]) => start < b && end > a)) continue
      usedRanges.push([start, end])
      hits.push({
        value: /^(?:true|yes|enabled|enable|active|on|confirmed|required|included|include)$/.test(word),
        start,
        end,
        text: text.slice(start, end),
        guard: isRangeRetracted(start, end, scopeInfo) ? { code: 'RETRACTED_MENTION' } : null
      })
    }
  }

  return hits.sort((a, b) => a.start - b.start)
}

function extractFlatDeterministic(text, schema, prefix = '', scopeInfo = null, maskedText = null) {
  const effectiveText = maskedText ?? maskRetractedRanges(text, scopeInfo)
  const fields = {}
  const spans = {}
  const issues = []
  const candidates = []
  const flatCoreSchema = {}
  const quantityIssues = quantities(effectiveText).issues || []

  for (const [key, spec] of Object.entries(schema)) {
    if (FLAT_DET_TYPES.has(spec.type)) {
      const copy = { type: spec.type }
      for (const prop of ['values', 'required', 'unit', 'label', 'aliases', 'pattern']) {
        if (spec[prop] !== undefined) copy[prop] = spec[prop]
      }
      flatCoreSchema[key] = copy
    }
  }

  if (Object.keys(flatCoreSchema).length) {
    const coreRes = extract(effectiveText, flatCoreSchema)
    for (const [key, value] of Object.entries(coreRes.fields)) {
      defineHiddenProperty(fields, key, value)
      defineHiddenProperty(spans, key, coreRes.spans[key])
    }
    for (const issue of coreRes.issues) {
      if (issue.code !== 'NO_FIELDS_EXTRACTED') {
        const fieldPath = issue.field ? (prefix ? `${prefix}.${issue.field}` : issue.field) : undefined
        issues.push(fieldPath ? { ...issue, field: fieldPath } : issue)
      }
    }
    candidates.push(...(coreRes.candidates || []))
  }

  for (const [key, spec] of Object.entries(schema)) {
    const fieldPath = prefix ? `${prefix}.${key}` : key
    if (spec.type === 'object') {
      const sub = extractFlatDeterministic(text, spec.properties, fieldPath, scopeInfo, effectiveText)
      if (Object.keys(sub.fields).length) {
        defineHiddenProperty(fields, key, sub.fields)
        defineHiddenProperty(spans, key, sub.spans)
      } else if (spec.nullable) {
        defineHiddenProperty(fields, key, null)
        defineHiddenProperty(spans, key, null)
      } else {
        issues.push({ code: 'REQUIRES_ASYNC_SEMANTIC', field: fieldPath, reason: 'Needs async' })
      }
      issues.push(...sub.issues)
      candidates.push(...sub.candidates)
      continue
    }

    if (spec.type === 'array') {
      if (spec.nullable) {
        defineHiddenProperty(fields, key, null)
        defineHiddenProperty(spans, key, null)
      } else {
        issues.push({ code: 'REQUIRES_ASYNC_SEMANTIC', field: fieldPath, reason: 'Needs async' })
      }
      continue
    }

    if (spec.type === 'boolean') {
      const hits = collectBooleanMentions(effectiveText, key, spec, scopeInfo).filter(hit => !hit.guard)
      const unique = []
      const seen = new Set()
      for (const hit of hits) {
        if (!seen.has(String(hit.value))) {
          seen.add(String(hit.value))
          unique.push(hit)
        }
      }
      if (unique.length === 1) {
        defineHiddenProperty(fields, key, unique[0].value)
        defineHiddenProperty(spans, key, {
          start: unique[0].start,
          end: unique[0].end,
          text: unique[0].text
        })
      } else if (unique.length > 1) {
        issues.push({
          code: 'AMBIGUOUS_FIELD_VALUE',
          field: fieldPath,
          reason: `Multiple "${fieldPath}"`,
          candidates: unique.map(item => ({ value: item.value, label: item.text }))
        })
      } else if (spec.nullable && !spec.required) {
        defineHiddenProperty(fields, key, null)
        defineHiddenProperty(spans, key, null)
      } else if (spec.required) {
        issues.push(makeMissingRequiredIssue(fieldPath))
      }
    } else if (!Object.hasOwn(fields, key) && spec.nullable && !spec.required) {
      defineHiddenProperty(fields, key, null)
      defineHiddenProperty(spans, key, null)
    }
  }

  return { fields, spans, issues, candidates, quantityIssues }
}

function buildFieldPrompt(path, spec, parentSpec) {
  let desc = (spec.description || parentSpec?.description || '').trim()
  const aliases = spec.aliases || parentSpec?.aliases || []
  const enumVals =
    spec.type === 'enum' && Array.isArray(spec.values)
      ? spec.values.filter(v => v != null).map(String)
      : []

  if (path.includes('.') || path.includes('[]')) {
    const parentWord = path
      .split(/[.\[]/)[0]
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .toLowerCase()
    if (desc && !desc.toLowerCase().includes(parentWord.split(' ')[0])) {
      desc = `${parentWord} ${desc}`
    } else if (!desc) {
      const leafWord = (path.split('.').pop() || path)
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ')
        .toLowerCase()
      desc = `${parentWord} ${leafWord}`
    }
  }

  return (
    path +
    (aliases.length ? ` (${aliases.join(', ')})` : '') +
    (desc ? `: ${desc}` : '') +
    (enumVals.length ? ` [${enumVals.join(', ')}]` : '')
  )
}

/**
 * Flattens nested objects and arrays in an extraction schema into leaf descriptors for neural inference.
 */
export function flattenSchemaForNeural(schema, prefix = '', arrayRoot = null, out = []) {
  for (const [key, spec] of Object.entries(schema)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (spec.type === 'object') {
      flattenSchemaForNeural(spec.properties, path, arrayRoot, out)
      continue
    }
    if (spec.type === 'array') {
      const itemPath = `${path}[]`
      if (spec.items.type === 'object') {
        flattenSchemaForNeural(spec.items.properties, itemPath, path, out)
      } else {
        out.push({
          path: itemPath,
          key,
          arrayRoot: path,
          subPath: null,
          isPrimitiveArray: true,
          spec: spec.items,
          parentSpec: spec,
          promptText: buildFieldPrompt(itemPath, spec.items, spec)
        })
      }
      continue
    }
    out.push({
      path,
      key,
      arrayRoot,
      subPath: arrayRoot ? path.slice(arrayRoot.length + 3) : null,
      isPrimitiveArray: false,
      spec,
      parentSpec: null,
      promptText: buildFieldPrompt(path, spec, null)
    })
  }
  return out
}

export function batchSchemaFields(flatFields, tokenizer, maxSeqLen, promptMode = 'full') {
  const schemaBudget = Math.max(16, maxSeqLen - (maxSeqLen < 320 ? Math.max(64, maxSeqLen - 64) : 256) - 3)
  const cap = promptMode === 'concise' ? 10 : promptMode === 'compact' ? 11 : schemaBudget - 1

  const encoded = flatFields.map((field, index) => {
    const rawIds = tokenizer.encodeNoSpecial(promptMode === 'concise' ? field.path : field.promptText)
    return {
      ...field,
      index,
      tokenIds: [tokenizer.fldId, ...rawIds.slice(0, Math.min(rawIds.length, Math.max(4, cap)))]
    }
  })

  const batches = []
  let current = []
  let currentLen = 0
  for (const field of encoded) {
    if (current.length && (currentLen + field.tokenIds.length > schemaBudget || current.length >= MAX_FIELDS)) {
      batches.push(current)
      current = []
      currentLen = 0
    }
    current.push(field)
    currentLen += field.tokenIds.length
  }
  if (current.length) batches.push(current)
  return batches
}

export async function createWasmExtractEngine(assets, opts = {}) {
  if (import.meta.funcsNative) throw Error('Use the native model handle')
  if (!_cachedWasmBytes) {
    _cachedWasmBytes = await loadAssetBytes(WASM_URL, { signal: opts.signal })
  }
  const wasmBytes = opts.wasmBytes
    ? await loadAssetBytes(opts.wasmBytes, { signal: opts.signal })
    : _cachedWasmBytes

  const vocabText = assets.vocabBytes ? new TextDecoder().decode(assets.vocabBytes) : null
  const tokenizer = opts.tokenizerJson
    ? buildTokenizer({ tokenizerJson: opts.tokenizerJson })
    : vocabText?.trimStart().startsWith('{')
      ? buildTokenizer({ tokenizerJson: JSON.parse(vocabText) })
      : buildTokenizer({ vocabText: vocabText || '' })

  const wasmModule = await WebAssembly.compile(wasmBytes)
  if (WebAssembly.Module.imports(wasmModule).length) {
    throw new Error('WASM expects 0 imports')
  }
  const exports = (await WebAssembly.instantiate(wasmModule, {})).exports
  const modelU8 = assets.modelBytes

  const alloc = bytes => {
    const ptr = exports.fnc2_alloc(bytes)
    if (!ptr) throw new Error('fnc2_alloc failed')
    return ptr
  }

  const modelPtr = alloc(modelU8.byteLength)
  new Uint8Array(exports.memory.buffer, modelPtr, modelU8.byteLength).set(modelU8)
  if (exports.fnc2_init(modelPtr, modelU8.byteLength) !== 0) {
    throw new Error('fnc2_init failed')
  }

  const dv = new DataView(modelU8.buffer, modelU8.byteOffset, modelU8.byteLength)
  const hiddenDim = dv.getUint32(16, true)
  const maxSeqLen = dv.getUint32(40, true)
  const outCapacity = 2 + MAX_CANDIDATES * (8 + MAX_FIELDS) + MAX_CANDIDATES * MAX_CANDIDATES + MAX_FIELDS
  const cartridgePtr = alloc(PLTC_V2_MAX_BYTES)
  const idsPtr = alloc(maxSeqLen * 4)
  const ttypePtr = alloc(maxSeqLen * 4)
  const fldPosPtr = alloc(MAX_FIELDS * 4)
  const outPtr = alloc(outCapacity * 4)
  const embedPtr = alloc(hiddenDim * 4)

  let tokensPtr = 0

  return createSpanEngine(modelU8, tokenizer, assets.calibration || opts.calibration, {
    backend: 'wasm',
    load(u8) {
      new Uint8Array(exports.memory.buffer, cartridgePtr, u8.byteLength).set(u8)
      if (exports.fnc2_load_cartridge(cartridgePtr, u8.byteLength) !== 0) {
        throw new Error('fnc2_load_cartridge failed')
      }
    },
    unload() {
      if (exports.fnc2_unload_cartridge() !== 0) throw new Error('unload failed')
    },
    spans(ids, tokenTypes, fldPos, textStart, textEnd, maxWidth, topK, maxCands) {
      new Uint32Array(exports.memory.buffer, idsPtr, ids.length).set(ids)
      let ttypeAddr = 0
      if (tokenTypes) {
        new Uint32Array(exports.memory.buffer, ttypePtr, ids.length).set(tokenTypes)
        ttypeAddr = ttypePtr
      }
      new Uint32Array(exports.memory.buffer, fldPosPtr, fldPos.length).set(fldPos)

      const written = exports.fnc2_extract_spans(
        idsPtr,
        ttypeAddr,
        ids.length,
        fldPosPtr,
        fldPos.length,
        textStart,
        textEnd,
        maxWidth,
        topK,
        maxCands,
        outPtr,
        outCapacity
      )
      if (written < 0) throw new Error(`fnc2_extract_spans: ${written}`)

      return new Float32Array(exports.memory.buffer, outPtr, written)
    },
    embed(ids, pooling) {
      new Uint32Array(exports.memory.buffer, idsPtr, ids.length).set(ids)
      if (exports.fnc2_embed(idsPtr, ids.length, pooling === 'cls' ? 1 : 0, embedPtr) !== 0) {
        throw new Error('fnc2_embed failed')
      }
      return new Float32Array(exports.memory.buffer, embedPtr, hiddenDim).slice()
    },
    // Only the trainer requests per-token features. Keep inference allocation unchanged.
    forwardTokens(ids, textStart) {
      if (!ids.length || ids.length > maxSeqLen) throw new RangeError('Input exceeds model window')
      tokensPtr ||= alloc(maxSeqLen * hiddenDim * 4)
      new Uint32Array(exports.memory.buffer, idsPtr, ids.length).set(ids)
      new Uint32Array(exports.memory.buffer, ttypePtr, ids.length).fill(0).fill(1, textStart)
      const written = exports.fnc2_forward_tokens(idsPtr, ttypePtr, ids.length, tokensPtr)
      if (written !== ids.length) throw new Error('Failed to encode training example')
      return new Float32Array(exports.memory.buffer, tokensPtr, written * hiddenDim).slice()
    },
    memoryBytes: () => exports.memory.buffer.byteLength
  })
}

// Decode the same packed span logits, thresholds and cartridge metadata for both targets.
function createSpanEngine(modelU8, tokenizer, calibration, kernel) {
  const dv = new DataView(modelU8.buffer, modelU8.byteOffset, modelU8.byteLength)
  const flags = dv.getUint32(8, true)
  const hiddenDim = dv.getUint32(16, true)
  const headHidden = dv.getUint32(36, true)
  const maxSeqLen = dv.getUint32(40, true)
  const headerTemp = dv.getFloat32(80, true)
  const headerNoneBias = dv.getFloat32(84, true)
  const hasSpanHead = (flags & FLAG_SPAN_HEAD) !== 0
  const hasSpanV2 = (flags & FLAG_SPAN_V2) !== 0

  const {
    calT: baseTemp,
    calNB: baseNoneBias,
    tauMap,
    defTau,
    scopeT,
    pT,
    pB,
    pTau
  } = parseCalibration(calibration, headerTemp, headerNoneBias)

  let activeCartridge = null
  const loadCartridge = (bytes, schema) => {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    if (u8.byteLength > PLTC_V2_MAX_BYTES) {
      throw new RangeError(`Cartridge > ${PLTC_V2_MAX_BYTES}`)
    }
    const parsed = parsePltc(u8)
    if (parsed.header.version !== 2) {
      throw new Error(`extract.create() requires a v2 .func cartridge (got v${parsed.header.version})`)
    }
    if (parsed.header.dimS !== hiddenDim) {
      throw new Error(`Cartridge requires a different model tier (dimS ${parsed.header.dimS} !== ${hiddenDim})`)
    }
    if (schema && parsed.jsValidators?.prompts) {
      const fields = flattenSchemaForNeural(schema)
      const { prompts, fields: expected } = parsed.jsValidators
      if (fields.length !== prompts.length || fields.some((f, i) =>
        f.promptText !== prompts[i] || f.spec.type !== expected[i]?.type || f.spec.unit !== expected[i]?.unit
      )) throw new Error('Cartridge schema mismatch. Use the generated schema with its original field order.')
    }
    kernel.load(u8)
    activeCartridge = parsed
    return parsed.header
  }

  const extractSpansRaw = (ids, tokenTypes, fldPos, textStart, textEnd, callOpts = {}) => {
    if (!hasSpanHead) throw new Error('Missing FLAG_SPAN_HEAD')
    const cartHdr = activeCartridge?.header
    const maxWidth = callOpts.maxWidth ?? cartHdr?.maxWidth ?? 24
    const topK = callOpts.topK ?? cartHdr?.topK ?? 24
    const maxCands = Math.min(MAX_CANDIDATES, callOpts.maxCands ?? cartHdr?.maxCands ?? 128)

    const buf = kernel.spans(ids, tokenTypes, fldPos, textStart, textEnd, maxWidth, topK, maxCands)
    const written = buf.length
    const numCands = Math.round(buf[0])
    const numFlds = Math.round(buf[1])
    const stride = 8 + numFlds
    const candidates = new Array(numCands)
    const effectiveTemp = cartHdr ? cartHdr.calT : baseTemp
    const biasAdj = cartHdr ? 0 : baseNoneBias - (Number.isFinite(headerNoneBias) ? headerNoneBias : 0)

    for (let c = 0; c < numCands; c++) {
      const base = 2 + c * stride
      const scopeLogits = [buf[base + 4], buf[base + 5], buf[base + 6], buf[base + 7]]
      const fieldLogits = new Array(numFlds)
      const fieldProbs = new Array(numFlds)
      for (let f = 0; f < numFlds; f++) {
        fieldLogits[f] = buf[base + 8 + f] + biasAdj
        fieldProbs[f] = sigmoid(fieldLogits[f] / effectiveTemp)
      }
      candidates[c] = {
        startTok: Math.round(buf[base]),
        endTok: Math.round(buf[base + 1]),
        startLogit: buf[base + 2],
        endLogit: buf[base + 3],
        scopeLogits,
        scopeProbs: softmax4(...scopeLogits),
        fieldLogits,
        fieldProbs
      }
    }

    const pairBase = 2 + numCands * stride
    const pairMatrix = new Float32Array(numCands * numCands)
    if (numCands > 0) {
      pairMatrix.set(buf.subarray(pairBase, pairBase + numCands * numCands))
    }

    let presenceLogits = null
    let presenceProbs = null
    if (hasSpanV2 && written >= pairBase + numCands * numCands + numFlds) {
      presenceLogits = new Float32Array(numFlds)
      presenceProbs = new Float32Array(numFlds)
      for (let f = 0; f < numFlds; f++) {
        presenceLogits[f] = buf[pairBase + numCands * numCands + f] + (cartHdr ? 0 : pB)
        presenceProbs[f] = sigmoid(presenceLogits[f] / pT)
      }
    }

    return { numCands, numFlds, candidates, pairMatrix, presenceLogits, presenceProbs }
  }

  const embed = (text, { pooling = 'mean', maxLen = 128 } = {}) => {
    const ids = tokenizer.encodeSingle(text, maxLen, maxSeqLen)
    return kernel.embed(ids, pooling)
  }

  return {
    backend: kernel.backend,
    tokenizer,
    hiddenDim,
    headHidden,
    maxSeqLen,
    hasSpanHead,
    hasSpanV2,
    presenceThresh: pTau,
    scopeAssertedThresh: scopeT,
    loadCartridge,
    unloadCartridge: () => {
      kernel.unload()
      activeCartridge = null
    },
    getActiveCartridge: () => activeCartridge,
    forwardTokens: kernel.forwardTokens,
    thresholdForField: (fieldIdx, fieldType) =>
      activeCartridge?.tensors?.field_thresh?.[fieldIdx] ??
      (typeof tauMap[fieldType] === 'number' ? tauMap[fieldType] : defTau),
    scopeThresholdForField: fieldIdx =>
      activeCartridge?.tensors?.scope_thresh?.[fieldIdx] ??
      activeCartridge?.header?.scopeAssertedThresh ??
      scopeT,
    thresholdForType: fieldType => (typeof tauMap[fieldType] === 'number' ? tauMap[fieldType] : defTau),
    extractSpansRawAsync: async (ids, tokenTypes, fldPos, textStart, textEnd, callOpts) =>
      extractSpansRaw(ids, tokenTypes, fldPos, textStart, textEnd, callOpts),
    embedAsync: async (text, embedOpts) => embed(text, embedOpts),
    embed,
    memoryBytes: kernel.memoryBytes,
    destroy: () => {
      activeCartridge = null
      kernel.close?.()
    }
  }
}

/**
 * Loads or returns a cached WebGPU or WASM SIMD128 neural extraction engine for the requested tier.
 */
export async function loadNeuralExtractEngine(opts = {}) {
  if (import.meta.funcsNative) {
    const { header, tokenizer, calibration, kernel } = globalThis.funcsNative.open(opts.tier || 'light')
    return createSpanEngine(header, tokenizer, calibration, kernel)
  }
  const config = getConfig()
  const target = opts.modelBytes || opts.modelUrl ? opts : opts.tier || config.defaultTier || 'light'
  const backend = opts.backend ?? config.backend ?? 'auto'
  const hasCartridge = Boolean(opts.cartridge || opts.cartridgeBytes || opts.cartridgeUrl)
  const isIsolated = Boolean(hasCartridge || opts.isolated)

  if (backend === 'webgpu' && !hasWebGPU(opts.navigator)) {
    throw new Error('WebGPU unavailable')
  }

  const assets = await resolveModelAssets(target, {
    onProgress: opts.onProgress,
    signal: opts.signal
  })
  const cacheKey = `${assets.sha256}:${backend}`
  if (!isIsolated && _engineCache.has(cacheKey)) {
    return _engineCache.get(cacheKey)
  }

  const buildEngine = async () => {
    if ((backend === 'webgpu' || (backend === 'auto' && !hasCartridge)) && hasWebGPU(opts.navigator)) {
      const vocabText = assets.vocabBytes ? new TextDecoder().decode(assets.vocabBytes) : undefined
      const gpuEngine = await createWebGPUExtractEngine({
        navigator: opts.navigator,
        modelBytes: assets.modelBytes,
        vocabText: vocabText && !vocabText.trimStart().startsWith('{') ? vocabText : undefined,
        tokenizerJson: vocabText && vocabText.trimStart().startsWith('{') ? JSON.parse(vocabText) : undefined,
        calibration: assets.calibration,
        requireWebGPU: backend === 'webgpu'
      })
      if (gpuEngine) {
        return {
          ...gpuEngine,
          getActiveCartridge: () => null,
          loadCartridge: () => {
            throw new Error('Cartridges require WASM')
          },
          thresholdForField: (_fieldIdx, fieldType) => gpuEngine.thresholdForType(fieldType),
          scopeThresholdForField: () => gpuEngine.scopeAssertedThresh,
          memoryBytes: () => 0
        }
      }
      if (backend === 'webgpu') {
        throw new Error('WebGPU unavailable')
      }
    }
    return createWasmExtractEngine(assets, opts)
  }

  if (isIsolated) return buildEngine()

  const promise = buildEngine()
  _engineCache.set(cacheKey, promise)
  try {
    return await promise
  } catch (err) {
    _engineCache.delete(cacheKey)
    throw err
  }
}

/**
 * Runs sliding-window neural span extraction over `text` for every flattened field in `schema`.
 */
export async function extractNeuralSpans(engine, text, schema, opts = {}) {
  const flatFields = flattenSchemaForNeural(schema)
  if (!flatFields.length || !engine.hasSpanHead) {
    return { flatFields, candidates: [], batches: 0, windows: 0 }
  }

  const { ids: textIds, offsets: textOffsets } = engine.tokenizer.encodeWithOffsets(text)
  if (!textIds.length) {
    return { flatFields, candidates: [], batches: 0, windows: 0 }
  }

  const cartridge = engine.getActiveCartridge?.()
  const promptMode =
    (opts.compactDesc ?? Boolean(cartridge && cartridge.header.flags & FLAG_COMPACT_DESC))
      ? 'compact'
      : (opts.conciseSchema ?? Boolean(cartridge && cartridge.header.flags & FLAG_FIELD_BANK))
        ? 'concise'
        : 'full'

  const batches = batchSchemaFields(flatFields, engine.tokenizer, engine.maxSeqLen, promptMode)
  const mergedBySpan = new Map()
  const pairAffinities = new Map()
  const fieldPresenceProbs = engine.hasSpanV2 ? new Float32Array(flatFields.length) : null
  const fieldPresenceLogits = engine.hasSpanV2
    ? new Float32Array(flatFields.length).fill(-1e9)
    : null
  let totalWindows = 0

  for (const batch of batches) {
    const schemaIds = []
    const fldPos = []
    for (const field of batch) {
      fldPos.push(1 + schemaIds.length)
      schemaIds.push(...field.tokenIds)
    }

    const textStart = 2 + schemaIds.length
    const textBudget = Math.max(16, engine.maxSeqLen - textStart - 1)
    const step = Math.max(1, textBudget - Math.min(WINDOW_STRIDE, Math.max(1, textBudget >> 1)))

    for (let wStart = 0; wStart < textIds.length; wStart += step) {
      totalWindows++
      const wEnd = Math.min(textIds.length, wStart + textBudget)
      const seq = [
        engine.tokenizer.clsId,
        ...schemaIds,
        engine.tokenizer.sepId,
        ...textIds.slice(wStart, wEnd),
        engine.tokenizer.sepId
      ]
      const tokenTypes = new Uint32Array(seq.length)
      tokenTypes.fill(1, textStart)

      const res = await engine.extractSpansRawAsync(seq, tokenTypes, fldPos, textStart, seq.length - 1, opts)

      if (fieldPresenceProbs && res.presenceProbs) {
        for (let f = 0; f < batch.length; f++) {
          const globalIdx = batch[f].index
          if (res.presenceProbs[f] > fieldPresenceProbs[globalIdx]) {
            fieldPresenceProbs[globalIdx] = res.presenceProbs[f]
            fieldPresenceLogits[globalIdx] = res.presenceLogits[f]
          }
        }
      }

      const winSpanKeys = new Array(res.numCands)
      for (let c = 0; c < res.numCands; c++) {
        const cand = res.candidates[c]
        const globalStartTok = wStart + cand.startTok - textStart
        const globalEndTok = wStart + cand.endTok - textStart
        if (globalStartTok < 0 || globalEndTok >= textOffsets.length || globalStartTok > globalEndTok) {
          continue
        }

        let startUtf16 = textOffsets[globalStartTok][0]
        let endUtf16 = textOffsets[globalEndTok][1]
        while (startUtf16 < endUtf16 && /\s/.test(text[startUtf16])) startUtf16++
        while (endUtf16 > startUtf16 && /\s/.test(text[endUtf16 - 1])) endUtf16--
        if (startUtf16 >= endUtf16) continue

        const spanKey = `${startUtf16}:${endUtf16}`
        winSpanKeys[c] = spanKey
        const boundaryScore = cand.startLogit + cand.endLogit

        let record = mergedBySpan.get(spanKey)
        if (!record) {
          record = {
            start: startUtf16,
            end: endUtf16,
            text: text.slice(startUtf16, endUtf16),
            boundaryScore,
            scopeProbs: cand.scopeProbs,
            fieldProbs: new Array(flatFields.length).fill(0),
            fieldLogits: new Array(flatFields.length).fill(-1e9)
          }
          mergedBySpan.set(spanKey, record)
        } else if (boundaryScore > record.boundaryScore) {
          record.boundaryScore = boundaryScore
          record.scopeProbs = cand.scopeProbs
        }

        for (let f = 0; f < batch.length; f++) {
          const globalIdx = batch[f].index
          if (cand.fieldProbs[f] > record.fieldProbs[globalIdx]) {
            record.fieldProbs[globalIdx] = cand.fieldProbs[f]
            record.fieldLogits[globalIdx] = cand.fieldLogits[f]
          }
        }
      }

      for (let a = 0; a < res.numCands; a++) {
        if (!winSpanKeys[a]) continue
        for (let b = 0; b < res.numCands; b++) {
          if (!winSpanKeys[b]) continue
          const pairKey = `${winSpanKeys[a]}|${winSpanKeys[b]}`
          const affinity = res.pairMatrix[a * res.numCands + b]
          const prev = pairAffinities.get(pairKey)
          if (prev === undefined || affinity > prev) pairAffinities.set(pairKey, affinity)
        }
      }

      if (wEnd >= textIds.length) break
    }
  }

  return {
    flatFields,
    candidates: Array.from(mergedBySpan.values()),
    pairAffinities,
    fieldPresenceProbs,
    fieldPresenceLogits,
    batches: batches.length,
    windows: totalWindows
  }
}

function setNestedField(target, dottedPath, value) {
  const parts = dottedPath.split('.')
  let cur = target
  for (let i = 0; i < parts.length - 1; i++) {
    if (!Object.hasOwn(cur, parts[i]) || !cur[parts[i]] || typeof cur[parts[i]] !== 'object') {
      defineHiddenProperty(cur, parts[i], {})
    }
    cur = cur[parts[i]]
  }
  defineHiddenProperty(cur, parts.at(-1), value)
}

function deleteNestedField(target, dottedPath) {
  const parts = dottedPath.split('.')
  const trail = []
  let cur = target
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur || typeof cur !== 'object' || !Object.hasOwn(cur, parts[i])) return
    trail.push([cur, parts[i]])
    cur = cur[parts[i]]
  }
  if (cur && typeof cur === 'object') delete cur[parts.at(-1)]
  for (let i = trail.length - 1; i >= 0; i--) {
    const [parent, key] = trail[i]
    if (parent[key] && typeof parent[key] === 'object' && !Array.isArray(parent[key]) && !Object.keys(parent[key]).length) {
      delete parent[key]
    } else {
      break
    }
  }
}

function getNestedField(target, dottedPath) {
  let cur = target
  for (const key of dottedPath.split('.')) {
    if (!cur || typeof cur !== 'object' || !Object.hasOwn(cur, key)) return undefined
    cur = cur[key]
  }
  return cur
}

function findClauseIndex(charStart, scopeInfo) {
  if (!scopeInfo?.clauses?.length) return 0
  let bestIdx = 0
  let bestDist = Infinity
  for (let i = 0; i < scopeInfo.clauses.length; i++) {
    const clause = scopeInfo.clauses[i]
    if (charStart >= clause.start && charStart <= clause.end) return i
    const dist = charStart < clause.start ? clause.start - charStart : charStart - clause.end
    if (dist < bestDist) {
      bestDist = dist
      bestIdx = i
    }
  }
  return bestIdx
}

function listArrayFields(schema, prefix = '', out = []) {
  for (const [key, spec] of Object.entries(schema)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (spec.type === 'array') out.push({ path, key, spec })
    else if (spec.type === 'object') listArrayFields(spec.properties, path, out)
  }
  return out
}

function isAnchorField(subPath, subSpec) {
  return Boolean(
    subSpec?.required ||
      /\b(?:name|title|item|product|sku|id|label|role|description|service|drug|medication|ingredient|charge|carrier)\b/i.test(
        subPath
      )
  )
}

function hasStructuralSeparator(text) {
  return /(?:\r?\n|\||;|\s[•*-]\s|\s—\s|\s–\s|(?:^|\s)\d+[.)]\s)/.test(text)
}

function hasListSeparator(text) {
  return /(?:[,;/|\n•]|\band\b|\s—\s|\s–\s)/i.test(text)
}

function clusterObjectArray(arraySpec, subDescriptors, bySubField, pairAffinities, issues, arrayPath, text, table = false) {
  const pool = []
  for (const subField of subDescriptors) {
    const sorted = (bySubField.get(subField.path) || [])
      .slice()
      .sort((a, b) => (Math.abs(b.prob - a.prob) > 1e-4 ? b.prob - a.prob : a.end - a.start - (b.end - b.start)))
    const kept = []
    for (const cand of sorted) {
      if (
        subField.spec?.type === 'string' &&
        hasStructuralSeparator(cand.text) &&
        sorted.some(other => !hasStructuralSeparator(other.text))
      ) {
        continue
      }
      if (!kept.some(prev => cand.start < prev.end && cand.end > prev.start)) {
        kept.push({ ...cand, subPath: subField.subPath, subSpec: subField.spec })
      }
    }
    pool.push(...kept)
  }

  pool.sort((a, b) => {
    const diff =
      b.prob * (isAnchorField(b.subPath, b.subSpec) ? 1.05 : 1) -
      a.prob * (isAnchorField(a.subPath, a.subSpec) ? 1.05 : 1)
    return Math.abs(diff) > 1e-4 ? diff : a.end - a.start - (b.end - b.start)
  })

  const nonOverlapping = []
  const countsBySubPath = new Map()
  for (const cand of pool) {
    if (!nonOverlapping.some(prev => cand.start < prev.end && cand.end > prev.start)) {
      nonOverlapping.push(cand)
      countsBySubPath.set(cand.subPath, (countsBySubPath.get(cand.subPath) || 0) + 1)
    }
  }

  let primarySubPath = null
  let bestAnchorScore = -1
  for (const subField of subDescriptors) {
    const count = countsBySubPath.get(subField.subPath) || 0
    if (count) {
      const score = (isAnchorField(subField.subPath, subField.spec) ? 100 : 0) + count
      if (score > bestAnchorScore) {
        bestAnchorScore = score
        primarySubPath = subField.subPath
      }
    }
  }

  const anchors = nonOverlapping
    .filter(cand => cand.subPath === primarySubPath)
    .sort((a, b) => a.start - b.start)
  const others = nonOverlapping
    .filter(cand => cand.subPath !== primarySubPath)
    .sort(
      (a, b) =>
        isAnchorField(b.subPath, b.subSpec) - isAnchorField(a.subPath, a.subSpec) ||
        (Math.abs(b.prob - a.prob) > 0.05 ? b.prob - a.prob : a.start - b.start)
    )

  const clusters = anchors.map(anchor => ({
    fields: { [anchor.subPath]: anchor.value },
    spans: { [anchor.subPath]: anchor.span },
    members: [anchor],
    anchorStart: anchor.start,
    anchorEnd: anchor.end,
    minStart: anchor.start
  }))

  for (const cand of others) {
    let bestCluster = null
    let bestAffinity = -0.35
    for (const cluster of clusters) {
      if (Object.hasOwn(cluster.fields, cand.subPath)) continue
      let sum = 0
      for (const member of cluster.members) {
        const rawAB = pairAffinities.get(`${cand.spanKey}|${member.spanKey}`)
        const rawBA = pairAffinities.get(`${member.spanKey}|${cand.spanKey}`)
        const symAB = rawAB === undefined ? 0 : 2 * sigmoid(rawAB) - 1
        const symBA = rawBA === undefined ? 0 : 2 * sigmoid(rawBA) - 1
        const affinity = rawAB !== undefined && rawBA !== undefined ? 0.5 * (symAB + symBA) : symAB + symBA
        const lo = Math.min(member.end, cand.start)
        const hi = Math.max(member.start, cand.end)
        const crossesOtherAnchor =
          cluster.anchorStart !== undefined &&
          clusters.some(
            other =>
              other !== cluster &&
              other.anchorStart !== undefined &&
              other.anchorStart > Math.min(cluster.anchorStart, cand.start) &&
              other.anchorEnd < Math.max(cluster.anchorEnd, cand.end)
          )
        sum +=
          1.5 * affinity +
          (crossesOtherAnchor
            ? -3.5
            : table && !text.slice(lo, hi).includes('\n')
              ? 2
              : hasStructuralSeparator(text.slice(lo, hi))
                ? -2.5
                : cand.clauseIdx === member.clauseIdx
                  ? 1.25
                  : hi - lo <= 80
                    ? 0.4
                    : -0.4)
      }
      if (sum / cluster.members.length > bestAffinity) {
        bestAffinity = sum / cluster.members.length
        bestCluster = cluster
      }
    }

    if (bestCluster) {
      defineHiddenProperty(bestCluster.fields, cand.subPath, cand.value)
      defineHiddenProperty(bestCluster.spans, cand.subPath, cand.span)
      bestCluster.members.push(cand)
      if (cand.start < bestCluster.minStart) bestCluster.minStart = cand.start
    } else {
      clusters.push({
        fields: { [cand.subPath]: cand.value },
        spans: { [cand.subPath]: cand.span },
        members: [cand],
        anchorStart: cand.start,
        anchorEnd: cand.end,
        minStart: cand.start
      })
    }
  }

  const hasAnchorCluster = clusters.some(
    cluster => cluster.members.length >= 2 || cluster.members.some(m => isAnchorField(m.subPath, m.subSpec))
  )

  const filtered = clusters
    .filter(cluster => {
      if (cluster.members.length > 1) return true
      const member = cluster.members[0]
      if (hasAnchorCluster && !isAnchorField(member.subPath, member.subSpec) && member.prob < 0.85) {
        return false
      }
      if (member.prob >= 0.62) return true
      const companion = clusters.find(
        other =>
          other !== cluster &&
          other.members.length >= 2 &&
          other.members.some(om => om.subPath === member.subPath && om.clauseIdx === member.clauseIdx)
      )
      if (!companion) return true
      const prevMember = companion.members.find(
        om => om.subPath === member.subPath && om.clauseIdx === member.clauseIdx
      )
      return hasListSeparator(
        text.slice(Math.min(prevMember.end, member.start), Math.max(prevMember.end, member.start))
      )
    })
    .sort((a, b) => a.minStart - b.minStart)

  const outFields = []
  const outSpans = []
  const itemProps = arraySpec.items.properties
  for (let i = 0; i < filtered.length; i++) {
    const cluster = filtered[i]
    for (const [subKey, subSpec] of Object.entries(itemProps)) {
      if (!Object.hasOwn(cluster.fields, subKey)) {
        if (subSpec.nullable && !subSpec.required) {
          defineHiddenProperty(cluster.fields, subKey, null)
          defineHiddenProperty(cluster.spans, subKey, null)
        } else if (subSpec.required) {
          issues.push(makeMissingRequiredIssue(`${arrayPath}[${i}].${subKey}`))
        }
      }
    }
    outFields.push(cluster.fields)
    outSpans.push(cluster.spans)
  }

  const recoveredScores = []
  for (const cluster of filtered) {
    for (const hit of cluster.members) if (hit.recovered) recoveredScores.push(hit.prob)
  }
  return { fields: outFields, spans: outSpans, recoveredScores }
}

function needsNeuralPass(schema, fields, issues, prefix = '') {
  return Object.entries(schema).some(([key, spec]) => {
    const path = prefix ? `${prefix}.${key}` : key
    if (spec.type === 'object') {
      return needsNeuralPass(
        spec.properties,
        fields[key] && typeof fields[key] === 'object' ? fields[key] : {},
        issues,
        path
      )
    }
    return (
      spec.type === 'array' ||
      Boolean(spec.description) ||
      (Array.isArray(spec.aliases) && spec.aliases.length > 0) ||
      ((!Object.hasOwn(fields, key) || fields[key] === null) && !hasBlockingIssue(issues, path))
    )
  })
}

function finalizeNullAndRequired(schema, fields, spans, issues, prefix = '') {
  for (const [key, spec] of Object.entries(schema)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (spec.type === 'object' && Object.hasOwn(fields, key) && fields[key] && typeof fields[key] === 'object') {
      finalizeNullAndRequired(spec.properties, fields[key], spans[key], issues, path)
    } else if (!Object.hasOwn(fields, key)) {
      if (spec.nullable && !spec.required) {
        defineHiddenProperty(fields, key, null)
        defineHiddenProperty(spans, key, null)
      } else if (
        spec.required &&
        !issues.some(issue => issue.field === path && issue.code === 'MISSING_REQUIRED_FIELD')
      ) {
        issues.push(makeMissingRequiredIssue(path))
      }
    }
  }
}

export async function runNeuralExtractionPass(engine, text, schema, opts = {}, learnAttachment = null) {
  const scopeInfo = segmentSentencesAndClauses(text)
  const hasCartridge = Boolean(engine.getActiveCartridge?.())
  const base = hasCartridge
    ? { fields: {}, spans: {}, issues: [], candidates: [], quantityIssues: [] }
    : extractFlatDeterministic(text, schema, '', scopeInfo)

  const fields = { ...base.fields }
  const spans = { ...base.spans }
  const issues = base.issues.filter(issue => issue.code !== 'REQUIRES_ASYNC_SEMANTIC')
  const candidates = [...base.candidates]
  const confidences = []

  if (hasCartridge || needsNeuralPass(schema, fields, issues)) {
    const neuralRes = await extractNeuralSpans(engine, text, schema, opts)
    const validatorFields = engine.getActiveCartridge?.()?.jsValidators?.fields || null
    // The application can impose tighter bounds than the trained cartridge.
    // All paths must respect both, including recovered literals and table cells.
    const validate = (value, spec, index) => {
      const stored = validatorFields?.[index]
      if (stored && !validateLeafValue(value, stored).ok) return { ok: false }
      return validateLeafValue(value, spec)
    }
    const arrayCandidates = new Map()
    const presenceThreshold =
      typeof opts.presenceThreshold === 'number'
        ? opts.presenceThreshold
        : (engine.presenceThresh ?? 0.45)

    if (learnAttachment && learnAttachment.stepCount() > 0) {
      const candEmbeddings = new Map()
      for (const cand of neuralRes.candidates) {
        if (isInsideInjection(text, cand.start, cand.end)) continue
        const key = `${cand.start}:${cand.end}`
        let emb = candEmbeddings.get(key)
        if (!emb) {
          emb = await engine.embedAsync(cand.text, { pooling: 'mean' })
          candEmbeddings.set(key, emb)
        }
        learnAttachment.applyToCandidate(cand, emb)
      }
    }

    const recover = opts.recoverMissing !== false && opts.confidenceThreshold == null &&
      opts.presenceThreshold == null && !opts.ignorePresenceGate && !learnAttachment?.stepCount()
    const recovery = recover
      ? recoveryContext(text, neuralRes, presenceThreshold, c => isInsideInjection(text, c.start, c.end))
      : null
    const recovered = recovery && hasCartridge
      ? recoverProposals(text, neuralRes, recovery, presenceThreshold,
          neuralRes.flatFields.map((f, i) => engine.thresholdForField(i, f.spec.type)))
      : null

    for (let fieldIdx = 0; fieldIdx < neuralRes.flatFields.length; fieldIdx++) {
      const fieldDesc = neuralRes.flatFields[fieldIdx]
      const tau =
        typeof opts.confidenceThreshold === 'number'
          ? opts.confidenceThreshold
          : engine.thresholdForField(fieldIdx, fieldDesc.spec.type)
      const scopeThresh = engine.scopeThresholdForField(fieldIdx)
      const presenceOk =
        !engine.hasSpanV2 || !neuralRes.fieldPresenceProbs || opts.ignorePresenceGate
          ? true
          : neuralRes.fieldPresenceProbs[fieldIdx] >= presenceThreshold

      const rawHits = []
      for (const cand of neuralRes.candidates) {
        if (isInsideInjection(text, cand.start, cand.end)) continue
        if (cand.fieldProbs[fieldIdx] >= tau || recovered?.get(cand) === fieldIdx) {
          rawHits.push({ cand, prob: cand.fieldProbs[fieldIdx] })
        }
      }

      rawHits.sort((a, b) => b.prob - a.prob)
      const cleanHits = []
      const guardedHits = []

      for (const { cand, prob } of rawHits) {
        const ignoreCodes = ['FORMAT_CONTEXT']
        if (
          hasCartridge &&
          (['date', 'string', 'enum', 'boolean'].includes(fieldDesc.spec.type) ||
            (fieldDesc.spec.type === 'number' &&
              /^\s*[x×*]\s/i.test(text.slice(cand.end, Math.min(text.length, cand.end + 6)))))
        ) {
          ignoreCodes.push('ALTERNATIVE_OR_RANGE')
        }

        let symGuard = checkMentionGuard(recovery?.guardText ?? text, cand.start, cand.end, base.quantityIssues, {
          scopeInfo,
          fieldType: fieldDesc.spec.type,
          specUnit: fieldDesc.spec.unit,
          ignoreCodes,
          ignoreQuantityIssues:
            hasCartridge || ['string', 'email', 'url', 'boolean', 'enum'].includes(fieldDesc.spec.type)
        })
        if (fieldDesc.spec.type === 'boolean' && symGuard?.code === 'NEGATED_MENTION' &&
            recovered?.get(cand) !== fieldIdx) {
          symGuard = null
        }

        const [pAssert, pNeg, pRetract, pUncertain] = cand.scopeProbs
        const maxBadScope = Math.max(pNeg, pRetract, pUncertain)
        if (
          hasCartridge &&
          symGuard?.code === 'RETRACTED_MENTION' &&
          pAssert >= 0.8 &&
          !/\b(?:actually|instead|scratch\s+that|never\s+mind|cancel\s+that|no\s+longer)\b/i.test(
            text.slice(cand.end, Math.min(text.length, cand.end + 70))
          )
        ) {
          symGuard = null
        }

        const neuralGuard =
          pAssert < scopeThresh || (maxBadScope > pAssert && maxBadScope >= 0.5)
            ? pNeg >= pRetract && pNeg >= pUncertain
              ? fieldDesc.spec.type !== 'boolean'
                ? { code: 'NEGATED_MENTION', reason: 'Neural negated' }
                : null
              : pRetract >= pUncertain
                ? { code: 'RETRACTED_MENTION', reason: 'Neural retracted' }
                : { code: 'QUALIFIED_MENTION', reason: 'Neural uncertain' }
            : null

        if (symGuard || neuralGuard) {
          if (recovered?.get(cand) !== fieldIdx) guardedHits.push({ cand, prob, guard: symGuard || neuralGuard })
          continue
        }
        if (!presenceOk && cand.learnedBoostedField !== fieldIdx && recovered?.get(cand) !== fieldIdx) continue

        let normalized = normalizeLeafValue(cand.text, fieldDesc.spec)
        if (!normalized.ok && fieldDesc.spec.type === 'boolean') {
          normalized = normalizeLeafValue(cand.text, fieldDesc.spec, true)
          if (!normalized.ok) {
            normalized = normalizeLeafValue(
              text.slice(Math.max(0, cand.start - 20), cand.end),
              fieldDesc.spec,
              true
            )
          }
        }

        if (
          !normalized.ok &&
          normalized.needsSemanticEnum &&
          fieldDesc.spec.type === 'enum' &&
          fieldDesc.spec.values?.length >= 2 &&
          fieldDesc.spec.values.length <= 32
        ) {
          const queryVec = await engine.embedAsync(cand.text, { pooling: 'mean' })
          let bestVal = null
          let bestScore = -1
          let secondScore = -1
          for (const val of fieldDesc.spec.values) {
            const valVec = await engine.embedAsync(String(val), { pooling: 'mean' })
            const sim = dotProduct(queryVec, valVec)
            if (sim > bestScore) {
              secondScore = bestScore
              bestScore = sim
              bestVal = val
            } else if (sim > secondScore) {
              secondScore = sim
            }
          }
          if (bestVal && (fieldDesc.spec.values.length < 2 || bestScore - secondScore >= 0.02)) {
            normalized = { ok: true, value: bestVal }
          }
        }

        if (!normalized.ok) {
          if (recovered?.get(cand) === fieldIdx) continue
          if (normalized.code === 'UNIT_MISMATCH' || normalized.code === 'AMBIGUOUS_DATE') {
            issues.push({
              code: normalized.code,
              field: fieldDesc.path,
              reason: normalized.reason,
              start: cand.start,
              end: cand.end
            })
          }
          continue
        }

        const validated = validate(normalized.value, fieldDesc.spec, fieldIdx)
        if (validated.ok) {
          cleanHits.push({
            value: validated.value,
            span: { start: cand.start, end: cand.end, text: cand.text },
            prob,
            recovered: recovered?.get(cand) === fieldIdx,
            spanKey: `${cand.start}:${cand.end}`,
            start: cand.start,
            end: cand.end,
            clauseIdx: findClauseIndex(cand.start, scopeInfo)
          })
        }
      }

      if (!hasCartridge && !fieldDesc.arrayRoot) {
        const existingVal = getNestedField(fields, fieldDesc.path)
        const existingSpan = getNestedField(spans, fieldDesc.path)
        if (existingVal !== undefined && existingVal !== null) {
          let keepExisting = true
          if (existingSpan && typeof existingSpan.start === 'number') {
            const badScope = neuralRes.candidates
              .filter(c => c.start < existingSpan.end && c.end > existingSpan.start)
              .find(c => {
                const [pa, pn, pr, pu] = c.scopeProbs
                return pa < scopeThresh || (Math.max(pn, pr, pu) > pa && Math.max(pn, pr, pu) >= 0.5)
              })
            if (badScope) {
              keepExisting = false
              const [, pn, pr, pu] = badScope.scopeProbs
              issues.push({
                code:
                  pn >= pr && pn >= pu
                    ? 'NEGATED_MENTION'
                    : pr >= pu
                      ? 'RETRACTED_MENTION'
                      : 'QUALIFIED_MENTION',
                field: fieldDesc.path,
                reason: 'Neural scope rejected',
                start: existingSpan.start,
                end: existingSpan.end
              })
            }
          }

          if (
            keepExisting &&
            (fieldDesc.spec.description ||
              (Array.isArray(fieldDesc.spec.aliases) && fieldDesc.spec.aliases.length > 0))
          ) {
            if (!presenceOk) {
              keepExisting = false
            } else if (!['enum', 'boolean'].includes(fieldDesc.spec.type)) {
              const windowText = text
                .slice(Math.max(0, existingSpan.start - 80), Math.min(text.length, existingSpan.end + 40))
                .toLowerCase()
              const hasKeyword = fieldKeywords(fieldDesc.key, fieldDesc.spec).some(kw =>
                new RegExp(`\\b${escapeRegex(kw)}\\b`, 'i').test(windowText)
              )
              if (!hasKeyword && !cleanHits.length && !rawHits.length) {
                keepExisting = false
              }
            }
          }

          if (keepExisting) {
            removeIssues(issues, fieldDesc.path, ['MISSING_REQUIRED_FIELD', 'NO_FIELDS_EXTRACTED'])
            confidences.push(1)
            continue
          }
          deleteNestedField(fields, fieldDesc.path)
          deleteNestedField(spans, fieldDesc.path)
        }
        if (hasBlockingIssue(issues, fieldDesc.path)) continue
      }

      for (const guarded of guardedHits) {
        if (guarded.guard.code === 'RETRACTED_MENTION' && cleanHits.length) continue
        if (!issues.some(i => i.field === fieldDesc.path && i.start === guarded.cand.start && i.end === guarded.cand.end)) {
          const item = {
            value: guarded.cand.text,
            label: guarded.cand.text,
            score: +guarded.prob.toFixed(4)
          }
          issues.push({
            code: guarded.guard.code,
            field: fieldDesc.path,
            reason: guarded.guard.reason,
            start: guarded.cand.start,
            end: guarded.cand.end,
            candidates: [item]
          })
          candidates.push({ field: fieldDesc.path, ...item })
        }
      }

      if (fieldDesc.arrayRoot) {
        if (!arrayCandidates.has(fieldDesc.arrayRoot)) {
          arrayCandidates.set(fieldDesc.arrayRoot, new Map())
        }
        arrayCandidates.get(fieldDesc.arrayRoot).set(fieldDesc.path, cleanHits)
        continue
      }

      if (cleanHits.length) {
        const best = cleanHits[0]
        const competing =
          fieldDesc.spec.type === 'boolean'
            ? null
            : cleanHits.find(
                other =>
                  String(other.value) !== String(best.value) &&
                  (other.start >= best.end || other.end <= best.start) &&
                  (hasCartridge
                    ? best.prob < 0.68 && best.prob - other.prob < 0.02
                    : best.prob - other.prob < 0.05)
              )
        if (competing) {
          const candPair = [
            { value: best.value, label: best.span.text, score: +best.prob.toFixed(4) },
            { value: competing.value, label: competing.span.text, score: +competing.prob.toFixed(4) }
          ]
          issues.push({
            code: 'AMBIGUOUS_FIELD_VALUE',
            field: fieldDesc.path,
            reason: `Multiple "${fieldDesc.path}"`,
            candidates: candPair,
            question: `Which "${fieldDesc.path}"?`
          })
          candidates.push(...candPair)
        } else {
          setNestedField(fields, fieldDesc.path, best.value)
          setNestedField(spans, fieldDesc.path, best.span)
          removeIssues(issues, fieldDesc.path, ['MISSING_REQUIRED_FIELD', 'NO_FIELDS_EXTRACTED'])
          confidences.push(best.prob)
        }
      }
    }

    for (const arr of listArrayFields(schema)) {
      const subMap = arrayCandidates.get(arr.path)
      const subDescs = neuralRes.flatFields.filter(f => f.arrayRoot === arr.path)
      if (!subMap || !subDescs.length) continue

      if (arr.spec.items.type !== 'object') {
        const sorted = (subMap.get(`${arr.path}[]`) || []).slice().sort((a, b) => a.start - b.start)
        const kept = []
        const seen = new Set()
        for (const cand of sorted) {
          if (!kept.some(prev => cand.start < prev.end && cand.end > prev.start) && !seen.has(String(cand.value))) {
            seen.add(String(cand.value))
            kept.push(cand)
            confidences.push(cand.prob)
          }
        }
        if (kept.length) {
          setNestedField(fields, arr.path, kept.map(item => item.value))
          setNestedField(spans, arr.path, kept.map(item => item.span))
          removeIssues(issues, arr.path, ['MISSING_REQUIRED_FIELD', 'NO_FIELDS_EXTRACTED'])
        }
      } else {
        const group = (hits, warnings, table) => clusterObjectArray(
          arr.spec, subDescs, hits, neuralRes.pairAffinities || new Map(), warnings, arr.path, text, table
        )
        const table = recovery && text.split('\n').filter(line => line.includes('|')).length >= 2
        let warnings = []
        let clustered = group(subMap, warnings, table)
        // A new anchor can reorder the entire array. Keep existing assignments
        // when extra hits would overwrite or shift an already accepted value.
        if (!table && [...subMap.values()].some(hits => hits.some(hit => hit.recovered))) {
          const prior = new Map()
          for (const [key, hits] of subMap) prior.set(key, hits.filter(h => !h.recovered))
          const oldIssues = []
          const old = group(prior, oldIssues, false)
          const complete = rows => rows.filter(row => subDescs.every(d => row[d.subPath] != null)).length
          if (complete(clustered.fields) <= complete(old.fields) && old.fields.some((row, i) =>
            Object.entries(row).some(([k, v]) => v != null && clustered.fields[i]?.[k] !== v)
          )) {
            clustered = old
            warnings = oldIssues
          }
        }
        confidences.push(...clustered.recoveredScores)
        issues.push(...warnings)
        if (clustered.fields.length) {
          setNestedField(fields, arr.path, clustered.fields)
          setNestedField(spans, arr.path, clustered.spans)
          removeIssues(issues, arr.path, ['MISSING_REQUIRED_FIELD', 'NO_FIELDS_EXTRACTED'])
        }
      }
    }
    if (recovery && Object.values(fields).some(v => v != null)) {
      for (const [i, field] of neuralRes.flatFields.entries()) {
        const { path, spec, arrayRoot } = field
        if (arrayRoot || getNestedField(fields, path) != null ||
            issues.some(issue => issue.field === path && issue.code !== 'MISSING_REQUIRED_FIELD')) continue
        const hit = literalValue(text, field, neuralRes.flatFields)
        if (!hit?.span || !canFill(text, hit.span, recovery, spans)) continue
        const { span } = hit
        if (isInsideInjection(text, span.start, span.end)) continue
        const guard = checkMentionGuard(recovery.guardText, span.start, span.end, base.quantityIssues, {
          scopeInfo, fieldType: spec.type, specUnit: spec.unit,
          // A hyphen in a labeled ID can look like a minus sign to the quantity parser.
          ignoreContained: spec.type === 'string' && /(?:Id|Number)$/.test(field.key) &&
            /^[A-Z][A-Z0-9]*-\d[\w/-]*$/i.test(span.text)
        })
        if (guard && !(spec.type === 'boolean' && hit.value === false && guard.code === 'NEGATED_MENTION')) continue
        const cand = neuralRes.candidates.find(c => c.start === span.start && c.end === span.end)
        if (cand && cand.scopeProbs[0] < engine.scopeThresholdForField(i)) continue
        if (!cand && neuralRes.candidates.some(c =>
          c.start >= span.start && c.end <= span.end &&
          Math.max(c.scopeProbs[2], c.scopeProbs[3]) > 0.8 && c.boundaryScore > 0
        )) continue
        const value = hit.value ?? normalizeLeafValue(span.text, spec).value
        const validated = validate(value, spec, i)
        if (!validated.ok) continue
        setNestedField(fields, path, validated.value)
        setNestedField(spans, path, span)
        removeIssues(issues, path, ['MISSING_REQUIRED_FIELD'])
        confidences.push(cand?.fieldProbs[i] ?? 0)
      }
    }
    if (recover && hasCartridge && neuralRes.windows <= 8) {
      recoverInvoice(text, schema, { fields, spans, issues, candidates, confidences }, (s, spec, value, key) => {
        if (isInsideInjection(text, s.start, s.end)) return true
        // A correction explicitly naming an amount can retract a whole
        // sentence in Classic. Its issuer and document ID still apply.
        const identity = key === 'vendor' || key === 'invoiceNumber'
        const scope = identity ? {
          retractedRanges: scopeInfo.retractedRanges.filter(r =>
            !/^\s*(?:actually|i meant|correction)\s*[:,]?\s*(?:the )?(?:total|subtotal|tax|vat)\b/i.test(text.slice(r.end)))
        } : scopeInfo
        const guard = checkMentionGuard(text, s.start, s.end, [], { scopeInfo: scope, fieldType: spec.type })
        return guard && !(value === false && guard.code === 'NEGATED_MENTION')
      }, (value, spec, path) => validate(value, spec, neuralRes.flatFields.findIndex(f => f.path === path)))
    }
  }

  finalizeNullAndRequired(schema, fields, spans, issues)
  const nonNullCount = Object.values(fields).filter(
    val => val !== null && (!Array.isArray(val) || val.length > 0)
  ).length

  if (!nonNullCount && !issues.length) {
    issues.push({
      code: 'NO_FIELDS_EXTRACTED',
      reason: 'No matching fields',
      question: 'Provide values.'
    })
  }

  const escalateBelow = typeof opts.escalateBelow === 'number' ? opts.escalateBelow : 0
  const minConf = confidences.length ? Math.min(...confidences) : 0
  if (escalateBelow > 0 && nonNullCount > 0 && minConf < escalateBelow) {
    return makeExtractResult(
      'escalate',
      'escalate',
      {},
      {},
      [{ code: 'LOW_CONFIDENCE_ESCALATE', reason: 'Below escalateBelow' }],
      dedupeCandidates(candidates, true),
      'Escalate.',
      { backend: engine.backend || 'wasm' }
    )
  }

  const status = !issues.length ? (nonNullCount > 0 ? 'resolved' : 'unknown') : nonNullCount > 0 ? 'partial' : 'unknown'
  return makeExtractResult(
    status,
    status === 'unknown' ? 'clarify' : 'act',
    fields,
    spans,
    issues,
    dedupeCandidates(candidates, true),
    issues.find(issue => issue.question)?.question || (issues.length ? issues[0].reason : null),
    { backend: engine.backend || 'wasm' }
  )
}

async function createExtractLearnAttachment({
  fieldNames,
  inputDim,
  dim = 64,
  seed = 114,
  activationThreshold = 0.55,
  boostWeight = 6.0,
  penaltyWeight = 8.0
}) {
  if (fieldNames.length + 1 > dim) {
    throw new RangeError(`Too many fields for dim=${dim}`)
  }
  const { createWasmLearnMemory } = await import('./cartridge.mjs')
  const mem = await createWasmLearnMemory({ dim, mode: 'eq822' })
  const projector = inputDim !== dim ? buildOrthonormalMatrix(dim, inputDim, seed) : null
  const numFields = fieldNames.length
  const noneSlot = numFields
  const fieldIndexMap = new Map(fieldNames.map((name, idx) => [name, idx]))
  const targetBank = buildOrthonormalMatrix(numFields + 1, dim, seed + 1009)
  const compatHash = computeFmemCompatHash({ kind: 'extract', inputDim, dim, projectorSeed: seed })
  let stepCount = 0

  const resolveSlot = fieldRef => {
    if (fieldRef === 'NONE' || fieldRef === null) return noneSlot
    if (typeof fieldRef === 'number') {
      if (fieldRef >= 0 && fieldRef < numFields) return fieldRef
      throw new RangeError('Field out of range')
    }
    const exact = fieldIndexMap.get(fieldRef)
    if (exact !== undefined) return exact
    const suffixMatch = fieldNames.findIndex(path => path === fieldRef || path.split('.').pop() === fieldRef)
    if (suffixMatch >= 0) return suffixMatch
    throw new RangeError(`Unknown "${fieldRef}"`)
  }

  return {
    stepCount: () => stepCount,

    attach(vec, { field, notField, strength = 1.0 } = {}) {
      if (!field && !notField) {
        throw new TypeError('learn() requires field and/or notField')
      }
      const key = projectFmemVector(vec, projector, inputDim, dim)
      const val = new Float32Array(dim)
      if (field && notField) {
        const fSlot = resolveSlot(field)
        const nSlot = resolveSlot(notField)
        for (let i = 0; i < dim; i++) {
          val[i] = targetBank[fSlot * dim + i] - 0.5 * targetBank[nSlot * dim + i]
        }
        l2NormalizeInPlace(val)
      } else if (field) {
        const fSlot = resolveSlot(field)
        val.set(targetBank.subarray(fSlot * dim, (fSlot + 1) * dim))
      } else {
        const nSlot = resolveSlot(notField)
        for (let i = 0; i < dim; i++) {
          val[i] = -targetBank[nSlot * dim + i]
        }
      }
      mem.learn(key, val, strength)
      stepCount++
    },

    applyToCandidate(cand, vec) {
      cand.learnedBoostedField = null
      if (!stepCount) return
      const retrieved = mem.query(projectFmemVector(vec, projector, inputDim, dim))
      let normSq = 0
      for (let i = 0; i < dim; i++) normSq += retrieved[i] * retrieved[i]
      if (Math.sqrt(normSq) < activationThreshold) return

      let bestSlot = -1
      let bestDot = -Infinity
      let secondDot = -Infinity
      const dots = new Float32Array(numFields + 1)

      for (let slot = 0; slot <= numFields; slot++) {
        let dot = 0
        const off = slot * dim
        for (let i = 0; i < dim; i++) dot += retrieved[i] * targetBank[off + i]
        dots[slot] = dot
        if (dot > bestDot) {
          secondDot = bestDot
          bestDot = dot
          bestSlot = slot
        } else if (dot > secondDot) {
          secondDot = dot
        }
      }

      if (bestDot >= activationThreshold && bestDot - secondDot >= 0.15) {
        if (bestSlot === noneSlot) {
          for (let f = 0; f < numFields; f++) {
            cand.fieldLogits[f] -= penaltyWeight * bestDot
            cand.fieldProbs[f] = sigmoid(cand.fieldLogits[f])
          }
        } else {
          cand.fieldLogits[bestSlot] += boostWeight * bestDot
          cand.fieldProbs[bestSlot] = sigmoid(cand.fieldLogits[bestSlot])
          cand.learnedBoostedField = bestSlot
        }
      }

      for (let f = 0; f < numFields; f++) {
        if (dots[f] <= -0.25) {
          cand.fieldLogits[f] += penaltyWeight * dots[f]
          cand.fieldProbs[f] = sigmoid(cand.fieldLogits[f])
        }
      }
    },

    loadMemory(bytes) {
      const parsed = parseFmem(bytes, {
        expectedDim: dim,
        expectedKind: 'extract',
        expectedCompatHash: compatHash
      })
      mem.restore(
        remapFmemMatrix({
          parsed,
          curLabels: fieldNames,
          findNewIdx: label => fieldIndexMap.get(label) ?? -1,
          targetBank,
          dim,
          seed
        })
      )
      stepCount = parsed.header.stepCount
      return parsed.header
    },

    exportMemory: ({ dtype = 'f32' } = {}) =>
      encodeFmem({
        dim,
        dtype,
        inputDim,
        stepCount,
        eq822: true,
        kind: 'extract',
        compatHash,
        labels: fieldNames,
        projectorSeed: seed,
        matrix: mem.snapshot()
      }),

    reset: () => {
      mem.reset()
      stepCount = 0
    },

    dispose: () => mem.dispose?.()
  }
}

function useReader({ architecture }, bytes) {
  if (architecture === 'compact') {
    if (!isCompact(bytes)) throw Error('Compact requires a trained Compact cartridge.')
    return true
  }
  if (architecture === 'reader' && isCompact(bytes)) throw Error('Compact cartridge supplied to Reader')
  if (architecture === 'hybrid') {
    if (!isHybrid(bytes)) throw Error('Hybrid requires a trained Hybrid cartridge.')
    return true
  }
  if (architecture != null && architecture !== 'reader' && architecture !== 'classic') {
    throw Error('Choose classic, reader, hybrid or compact architecture')
  }
  if (architecture === 'classic' && isHead(bytes)) throw Error('Reader cartridge supplied to Classic')
  return architecture === 'reader' || isHead(bytes)
}

async function extractionCartridge(source, schema, opts) {
  const bytes = await resolveBinaryResource(source, {
    tier: opts.tier, signal: opts.signal, onProgress: opts.onProgress
  })
  // Original prebuilt files store ordered field descriptors without prompts.
  // Required flags are app policy and can change independently of training.
  if (typeof source === 'string' && Object.hasOwn(MANIFEST.cartridges, source) &&
      MANIFEST.cartridges[source].name === source) {
    const expected = parsePltc(bytes).jsValidators.fields
    const fields = flattenSchemaForNeural(schema)
    if (fields.length !== expected.length || fields.some(({ path, spec }, i) =>
      path !== expected[i].path || spec.type !== expected[i].type || spec.unit !== expected[i].unit ||
      (spec.type === 'enum' && JSON.stringify(spec.values) !== JSON.stringify(expected[i].values))
    )) throw new Error('Cartridge schema mismatch. Use the matching schema from @rosswaycaster/funcs/schemas.')
  }
  return bytes
}

/**
 * Asynchronous neural + neuro-symbolic schema extraction (`extract.async()`).
 */
export async function extractAsync(text, schema, opts = {}) {
  validateExtractInputs(text, schema)
  if (opts.semantic === false) return extract(text, schema, opts)
  if (!text.trim()) return makeEmptyInputResult()

  opts = { ...opts, tier: opts.tier ?? getConfig().defaultTier }
  const cartridge = opts.cartridge ? await extractionCartridge(opts.cartridge, schema, opts) : null
  if (useReader(opts, cartridge)) {
    if (import.meta.funcsNative) throw Error('Reader cartridges require the browser or Node runtime')
    else {
      const { createReader } = await import('./reader.mjs')
      const reader = await createReader(schema,opts,cartridge)
      try { return await reader.run(text) } finally { reader.dispose() }
    }
  }
  const engine = await loadNeuralExtractEngine(opts)
  if (opts.cartridge) {
    engine.loadCartridge(cartridge, schema)
  }
  return runNeuralExtractionPass(engine, text, schema, opts)
}

/**
 * Creates a reusable extractor instance supporting v2 `.func` cartridge hot-swapping
 * and portable `.mem.func` `.learn()` memory (`extract.create()`).
 */
export async function createExtractor(schema, opts = {}) {
  validateExtractInputs('', schema)
  opts = { ...opts, tier: opts.tier ?? getConfig().defaultTier }
  const cartridge = opts.cartridge ? await extractionCartridge(opts.cartridge, schema, opts) : null
  if (useReader(opts, cartridge)) {
    if (import.meta.funcsNative) throw Error('Reader cartridges require the browser or Node runtime')
    else {
      const { createReader } = await import('./reader.mjs')
      return createReader(schema,opts,cartridge)
    }
  }
  const fieldNames = flattenSchemaForNeural(schema).map(field => field.path)
  let engine = await loadNeuralExtractEngine({ ...opts, isolated: true })
  if (opts.cartridge) {
    engine.loadCartridge(cartridge, schema)
  }

  const learnAttachment = await createExtractLearnAttachment({
    fieldNames,
    inputDim: engine.hiddenDim
  })
  if (opts.memory) {
    learnAttachment.loadMemory(await resolveBinaryResource(opts.memory, { signal: opts.signal }))
  }

  let disposed = false
  const assertAlive = () => {
    if (disposed) throw new Error('Extractor disposed')
  }

  return {
    get backend() {
      return engine.backend
    },
    hiddenDim: engine.hiddenDim,

    async run(text, callOpts = {}) {
      assertAlive()
      validateExtractInputs(text, schema)
      return text.trim()
        ? runNeuralExtractionPass(engine, text, schema, { ...opts, ...callOpts }, learnAttachment)
        : makeEmptyInputResult()
    },

    async learn(_text, correction) {
      assertAlive()
      if (!correction || typeof correction.span !== 'string' || !correction.span.trim()) {
        throw new TypeError('learn() requires { span, field?, notField? }')
      }
      const vec = await engine.embedAsync(correction.span, { pooling: 'mean' })
      learnAttachment.attach(vec, correction)
    },

    exportMemory(exportOpts) {
      assertAlive()
      return learnAttachment.exportMemory(exportOpts)
    },

    async loadMemory(bytesOrUrl) {
      assertAlive()
      return learnAttachment.loadMemory(
        await resolveBinaryResource(bytesOrUrl, { signal: opts.signal })
      )
    },

    resetMemory() {
      assertAlive()
      learnAttachment.reset()
    },

    async swapCartridge(bytesOrUrl) {
      assertAlive()
      if (engine.backend === 'webgpu') {
        const wasmEngine = await loadNeuralExtractEngine({ ...opts, backend: 'wasm', isolated: true })
        engine.destroy?.()
        engine = wasmEngine
      }
      return engine.loadCartridge(await extractionCartridge(bytesOrUrl, schema, opts), schema)
    },

    dispose() {
      if (!disposed) {
        disposed = true
        learnAttachment.dispose()
        engine.destroy?.()
      }
    }
  }
}
