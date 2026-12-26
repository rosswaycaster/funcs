// Synchronous Tier 0 schema extractor (`extract()`) with lazy neural extensions
// (`extract.async()` and `extract.create()`). Browser-safe ESM (zero node:* imports).

import { quantities } from './core.mjs'
import { dedupeCandidates, defineHiddenProperty, escapeRegex, fieldKeywords } from './guard.mjs'

const EXTRACT_TYPES = new Set(['money', 'duration', 'percent', 'number', 'email', 'url', 'date', 'enum', 'string'])
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const NUMERIC_TYPES = ['money', 'duration', 'percent', 'number']
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')

const LEX_CLOCK = new Map(
  [
    ['ms millisecond milliseconds', 1e-3],
    ['s sec secs second seconds', 1],
    ['min mins minute minutes', 60],
    ['h hr hrs hour hours', 3600],
    ['d day days', 86400],
    ['wk wks week weeks', 604800]
  ].flatMap(([keys, secs]) => keys.split(' ').map(k => [k, secs]))
)

const CURRENCY_ALIASES = {}
for (const group of [
  ['$', 'USD'],
  ['€', 'EUR'],
  ['£', 'GBP', 'POUND'],
  ['¥', 'JPY', 'YEN'],
  ['¥', 'CNY', 'YUAN'],
  ['₹', 'INR', 'RUPEE']
]) {
  for (const item of group) CURRENCY_ALIASES[item] = group
}

const monthNumber = str => MONTHS.indexOf(str.slice(0, 3).toLowerCase()) + 1

const isValidDate = (year, month, day) =>
  year >= 1000 &&
  year <= 9999 &&
  month >= 1 &&
  month <= 12 &&
  day >= 1 &&
  day <= new Date(Date.UTC(year, month, 0)).getUTCDate()

const toIsoDate = (year, month, day) =>
  `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`

const currencyMatches = (specUnit, mentionUnit) =>
  !specUnit ||
  specUnit.trim().toUpperCase() === String(mentionUnit || '').trim().toUpperCase() ||
  Boolean(CURRENCY_ALIASES[specUnit.trim().toUpperCase()]?.includes(String(mentionUnit || '').trim().toUpperCase()))

function convertDuration(seconds, targetUnit) {
  if (!targetUnit) return seconds
  const factor = LEX_CLOCK.get(targetUnit.trim().toLowerCase())
  return factor ? Number((seconds / factor).toPrecision(12)) : null
}

function checkMentionGuard(text, start, end, quantityIssues, opts = {}) {
  const ignoreCodes = new Set(opts.ignoreCodes || [])
  const ignoreContained = Boolean(opts.ignoreContained)
  const adjacentCodes = new Set(['AMBIGUOUS_UNIT', 'UNSUPPORTED_UNIT', 'NUMBER_FORMAT', 'RANGE_OR_ALTERNATIVE'])

  for (const issue of quantityIssues) {
    if (
      issue.start === undefined ||
      issue.end === undefined ||
      ignoreCodes.has(issue.code) ||
      (ignoreContained && issue.start >= start && issue.end <= end)
    ) {
      continue
    }
    if ((start < issue.end && end > issue.start) || (adjacentCodes.has(issue.code) && (start === issue.end || end === issue.start))) {
      return { code: issue.code || 'GUARDED_MENTION', reason: issue.reason }
    }
  }

  const prefix = text.slice(Math.max(0, start - 160), start)
  let lastBreak = -1
  for (const m of prefix.matchAll(/(?:[,;\n]|—|--|\.(?=\s|$)|\b(?:but|however|instead|actually)\b(?!\s+of\b))/gi)) {
    if (m.index + m[0].length > lastBreak) lastBreak = m.index + m[0].length
  }
  const before = (lastBreak >= 0 ? prefix.slice(lastBreak) : prefix).toLowerCase()
  const suffix = text.slice(end, Math.min(text.length, end + 60))
  const afterMatch = suffix.match(/[,;\n]|—|--|\.(?=\s|$)|\b(?:but|however)\b/i)
  const after = (afterMatch ? suffix.slice(0, afterMatch.index) : suffix).toLowerCase()

  if (
    /\b(?:do not|don't|don’t|dont|never|cannot|can't|won't|wouldn't|shouldn't|couldn't|didn't|doesn't|isn't|aren't|avoid|without|neither|ignore|disregard|skip|omit|exclude|forget)\b/.test(
      before
    ) ||
    /(?:^|\s)(?:not|no|instead of|rather than|except)\s+(?:a\s+|an\s+|the\s+|to\s+|at\s+|on\s+|for\s+|be\s+)?$/.test(before) ||
    /^(?:not|no)\s+(?!problem\b|worries\b|doubt\b)/i.test(before.trim())
  ) {
    return { code: 'NEGATED_MENTION', reason: 'Negated, ignored, or excluded mention' }
  }

  if (
    /^\s*(?:or|–|—)\s+[^\s,;.]/.test(after) ||
    /^\s*to\s+(?:\d{4}-\d{2}-\d{2}|[$£€¥₹]?\d)/.test(after) ||
    /\b(?:either|between)\b[^,;.]{0,40}$/.test(before) ||
    /(?:^|\s)or\s+$/.test(before) ||
    /\bfrom\s+(?:\S+\s+to\s*)?$/.test(before) ||
    /(?:^|\s)(?:\d{4}-\d{2}-\d{2}|[$£€¥₹]?\d[\d.,]*)\s+(?:to|–|—|-)\s*$/i.test(before)
  ) {
    return { code: 'ALTERNATIVE_OR_RANGE', reason: 'Alternative or range needs clarification' }
  }

  return /(?:^|\s)(?:about|around|roughly|approximately|approx\.?|nearly|almost|at least|at most|up to|more than|less than|over|under|below|above|~|>|<)\s*$/.test(
    before
  )
    ? { code: 'QUALIFIED_MENTION', reason: 'Qualified or bounded value, not exact' }
    : null
}

function collectDates(text, quantityIssues) {
  const mentions = []
  const issues = []
  const used = []
  const overlaps = (a, b) => used.some(([x, y]) => a < y && b > x)
  const addDate = (value, start, end, rawText) =>
    mentions.push({
      kind: 'date',
      value,
      start,
      end,
      text: rawText,
      guard: checkMentionGuard(text, start, end, quantityIssues, {
        ignoreCodes: ['FORMAT_CONTEXT'],
        ignoreContained: true
      })
    })
  const pushInvalid = (m, label = 'calendar') =>
    issues.push({
      code: 'INVALID_DATE',
      reason: `Invalid ${label} date: ${m[0]}`,
      start: m.index,
      end: m.index + m[0].length
    })

  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g)) {
    const start = m.index
    const end = start + m[0].length
    used.push([start, end])
    if (!isValidDate(+m[1], +m[2], +m[3])) pushInvalid(m)
    else addDate(m[0], start, end, m[0])
  }

  const monthPat = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?'
  for (const [re, monthIdx, dayIdx] of [
    [new RegExp(`\\b(${monthPat})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'), 1, 2],
    [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${monthPat}),?\\s+(\\d{4})\\b`, 'gi'), 2, 1]
  ]) {
    for (const m of text.matchAll(re)) {
      const start = m.index
      const end = start + m[0].length
      if (overlaps(start, end)) continue
      used.push([start, end])
      const month = monthNumber(m[monthIdx])
      const day = +m[dayIdx]
      const year = +m[3]
      if (!isValidDate(year, month, day)) pushInvalid(m)
      else addDate(toIsoDate(year, month, day), start, end, m[0])
    }
  }

  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)) {
    const start = m.index
    const end = start + m[0].length
    if (overlaps(start, end)) continue
    used.push([start, end])
    const a = +m[1]
    const b = +m[2]
    const year = +m[3]
    if (a >= 1 && a <= 12 && b >= 1 && b <= 12 && a !== b) {
      issues.push({
        code: 'AMBIGUOUS_DATE',
        reason: `Ambiguous numeric date (MM/DD vs DD/MM): ${m[0]}`,
        start,
        end,
        candidates: [toIsoDate(year, a, b), toIsoDate(year, b, a)]
      })
    } else if (
      (a > 12 && b >= 1 && b <= 12 && isValidDate(year, b, a)) ||
      (b > 12 && a >= 1 && a <= 12 && isValidDate(year, a, b)) ||
      (a === b && a >= 1 && a <= 12 && isValidDate(year, a, b))
    ) {
      addDate(toIsoDate(year, a > 12 ? b : a, a > 12 ? a : b), start, end, m[0])
    } else {
      pushInvalid(m, 'numeric')
    }
  }

  return { mentions, issues }
}

function closestFieldName(text, mentionStart, fieldNames, schema) {
  const window = text.slice(Math.max(0, mentionStart - 80), mentionStart).toLowerCase()
  let bestField = null
  let bestPos = -1
  for (const field of fieldNames) {
    for (const kw of fieldKeywords(field, schema[field])) {
      for (const m of window.matchAll(new RegExp(`\\b${escapeRegex(kw)}\\b`, 'gi'))) {
        if (m.index >= bestPos) {
          bestPos = m.index
          bestField = field
        }
      }
    }
  }
  if (bestField !== null) return bestField

  // Fall back to unique component tokens across competing fields (e.g., "min" / "max" for minPrice / maxPrice).
  const tokenOwners = new Map()
  for (const field of fieldNames) {
    const tokens = new Set(
      fieldKeywords(field, schema[field])
        .flatMap(kw => kw.split(/\s+/))
        .filter(tok => tok.length >= 3)
    )
    for (const tok of tokens) {
      if (!tokenOwners.has(tok)) tokenOwners.set(tok, new Set())
      tokenOwners.get(tok).add(field)
    }
  }
  for (const [tok, owners] of tokenOwners) {
    if (owners.size !== 1) continue
    const owner = [...owners][0]
    for (const m of window.matchAll(new RegExp(`\\b${escapeRegex(tok)}\\b`, 'gi'))) {
      if (m.index >= bestPos) {
        bestPos = m.index
        bestField = owner
      }
    }
  }
  return bestField
}

export function extract(text, schema, opts = {}) {
  if (opts && typeof opts === 'object') {
    for (const key of ['tier', 'cartridge', 'memory', 'onProgress', 'signal']) {
      if (opts[key] !== undefined) {
        throw TypeError(`extract() is synchronous; use extract.async() or extract.create() for "${key}"`)
      }
    }
    if (opts.backend === 'webgpu') {
      throw TypeError('extract() is synchronous; use extract.async() or extract.create() for WebGPU')
    }
  }

  if (typeof text !== 'string') throw TypeError('Expected text string')
  if (text.length > 50000) throw RangeError('Read one message at a time')
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw TypeError('Expected schema object')

  const entries = Object.entries(schema)
  if (!entries.length) throw TypeError('Schema empty')
  for (const [key, spec] of entries) {
    if (RESERVED_KEYS.has(key)) throw TypeError(`Reserved "${key}"`)
    if (!spec || typeof spec !== 'object' || !EXTRACT_TYPES.has(spec.type)) {
      throw TypeError(`Unsupported type "${key}"`)
    }
    if (
      spec.type === 'enum' &&
      (!Array.isArray(spec.values) || !spec.values.length || !spec.values.every(v => typeof v === 'string' && v.trim()))
    ) {
      throw TypeError(`Enum "${key}" needs values[]`)
    }
  }

  if (!text.trim()) {
    const question = 'Provide text to extract fields from.'
    return {
      status: 'unknown',
      fields: {},
      spans: {},
      issues: [{ code: 'EMPTY_INPUT', reason: 'Empty input text', question }],
      candidates: [],
      blocked: null,
      question
    }
  }

  const quantRes = quantities(text)
  const quantIssues = quantRes.issues || []
  const dateParsed = collectDates(text, quantIssues)
  const emailMentions = Array.from(text.matchAll(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g), m => ({
    kind: 'email',
    value: m[0],
    start: m.index,
    end: m.index + m[0].length,
    text: m[0],
    guard: checkMentionGuard(text, m.index, m.index + m[0].length, quantIssues, { ignoreContained: true })
  }))
  const urlMentions = Array.from(text.matchAll(/\bhttps?:\/\/[^\s<>()"'`]+/gi), m => {
    let rawUrl = m[0]
    while (/[.,;:!?)\]]$/.test(rawUrl)) rawUrl = rawUrl.slice(0, -1)
    return {
      kind: 'url',
      value: rawUrl,
      start: m.index,
      end: m.index + rawUrl.length,
      text: rawUrl,
      guard: checkMentionGuard(text, m.index, m.index + rawUrl.length, quantIssues, {
        ignoreCodes: ['FORMAT_CONTEXT', 'UNSUPPORTED_UNIT', 'NUMBER_FORMAT', 'AMBIGUOUS_UNIT', 'RANGE_OVERFLOW'],
        ignoreContained: true
      })
    }
  })

  const nonQuantMentions = [...dateParsed.mentions, ...urlMentions, ...emailMentions]
  const quantMentions = quantRes.items
    .filter(item => !nonQuantMentions.some(m => item.start < m.end && item.end > m.start))
    .map(item => ({
      kind: item.kind,
      value: item.value,
      unit: item.unit,
      start: item.start,
      end: item.end,
      text: item.text,
      guard: checkMentionGuard(text, item.start, item.end, quantIssues)
    }))

  const fields = {}
  const spans = {}
  const issues = []
  const candidates = []
  const fieldsByType = new Map()
  for (const [key, spec] of entries) {
    if (!fieldsByType.has(spec.type)) fieldsByType.set(spec.type, [])
    fieldsByType.get(spec.type).push(key)
  }

  if (fieldsByType.has('date')) {
    for (const dateIssue of dateParsed.issues) {
      issues.push(dateIssue)
      for (const cand of dateIssue.candidates || []) {
        candidates.push({ field: fieldsByType.get('date')[0], value: cand })
      }
    }
  }

  for (const [key, spec] of entries) {
    let rawMentions = []
    if (NUMERIC_TYPES.includes(spec.type)) {
      rawMentions = quantMentions.filter(m => m.kind === spec.type)
    } else if (spec.type === 'email') {
      rawMentions = emailMentions
    } else if (spec.type === 'url') {
      rawMentions = urlMentions
    } else if (spec.type === 'date') {
      rawMentions = dateParsed.mentions
    } else if (spec.type === 'enum') {
      const used = []
      for (const val of [...spec.values].sort((a, b) => b.length - a.length)) {
        const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(val.trim()).replace(/[\s_-]+/g, '[\\s_-]+')}(?![A-Za-z0-9])`, 'gi')
        for (const m of text.matchAll(re)) {
          const start = m.index
          const end = start + m[0].length
          if (!used.some(([x, y]) => start < y && end > x)) {
            used.push([start, end])
            rawMentions.push({
              kind: 'enum',
              value: val,
              start,
              end,
              text: m[0],
              guard: checkMentionGuard(text, start, end, quantIssues)
            })
          }
        }
      }
      rawMentions.sort((a, b) => a.start - b.start)
    } else if (spec.type === 'string') {
      if (spec.pattern instanceof RegExp) {
        const flags = spec.pattern.flags.includes('g') ? spec.pattern.flags : `${spec.pattern.flags}g`
        rawMentions = Array.from(text.matchAll(new RegExp(spec.pattern.source, flags)), m => {
          const val = m[1] ?? m[0]
          const start = m.index + m[0].indexOf(val)
          const end = start + val.length
          return {
            kind: 'string',
            value: val,
            start,
            end,
            text: val,
            guard: checkMentionGuard(text, start, end, quantIssues)
          }
        })
      } else {
        const kwPat = fieldKeywords(key, spec).map(escapeRegex).join('|')
        const used = []
        const quotedRanges = []
        const regexList = []
        for (const [opPat, unquotedPat] of [
          ['\\s*[:=]\\s*', '([^,;\\n]+?)(?=\\s*(?:[,;\\n]|\\.(?:\\s|$)|$))'],
          ['\\s+(?:is|should be|as|to)\\s+', '([A-Za-z0-9][A-Za-z0-9 ._-]{0,60}?)(?=\\s+(?:and|with)\\s+[a-z][a-z0-9_ ]*\\s*(?:is|[:=])|[,;\\n.]|$)']
        ]) {
          for (const qPat of ['"([^"\\n]*)"', "'([^'\\n]*)'", unquotedPat]) {
            const isQuoted = qPat !== unquotedPat
            regexList.push({
              isQuoted,
              re: new RegExp(`\\b(?:${kwPat})${isQuoted ? opPat : opPat.replace('|as|to', '')}${qPat}`, 'gi')
            })
          }
        }
        for (const { re, isQuoted } of regexList) {
          for (const m of text.matchAll(re)) {
            if (isQuoted) {
              quotedRanges.push([m.index, m.index + m[0].length])
            }
            const rawVal = m[1].trim()
            if (!rawVal) continue
            const lead = m[1].length - m[1].trimStart().length
            const rawStart = m.index + m[0].lastIndexOf(m[1])
            const start = rawStart + lead
            const end = start + rawVal.length
            if (!isQuoted && quotedRanges.some(([qx, qy]) => start < qy && end > qx)) continue
            if (used.some(([x, y]) => start < y && end > x)) continue
            used.push([start, end])
            rawMentions.push({
              kind: 'string',
              value: rawVal,
              start,
              end,
              text: rawVal,
              guard: /^(?:none|n\/a|null|unknown|missing|nothing|not provided)$/i.test(rawVal)
                ? { code: 'NONE_PLACEHOLDER', reason: 'Explicitly empty or unavailable value' }
                : checkMentionGuard(text, start, end, quantIssues)
            })
          }
        }
        rawMentions.sort((a, b) => a.start - b.start)
      }
    }

    if (!['enum', 'string'].includes(spec.type) && fieldsByType.get(spec.type).length > 1) {
      rawMentions = rawMentions.filter(m => closestFieldName(text, m.start, fieldsByType.get(spec.type), schema) === key)
    }

    const guarded = rawMentions.filter(m => m.guard)
    const cleanMentions = rawMentions.filter(m => !m.guard)
    const validated = []

    for (const m of cleanMentions) {
      if (spec.type === 'money' && spec.unit && !currencyMatches(spec.unit, m.unit)) {
        issues.push({
          code: 'UNIT_MISMATCH',
          field: key,
          reason: `Expected currency ${spec.unit} for "${key}", got ${m.unit}`,
          start: m.start,
          end: m.end
        })
        continue
      }
      if (spec.type === 'duration' && spec.unit) {
        const converted = convertDuration(m.value, spec.unit)
        if (converted === null) {
          issues.push({
            code: 'UNSUPPORTED_UNIT',
            field: key,
            reason: `Unsupported target duration unit "${spec.unit}" for "${key}"`,
            start: m.start,
            end: m.end
          })
          continue
        }
        validated.push({ ...m, value: converted })
        continue
      }
      validated.push(m)
    }

    for (const g of guarded) {
      issues.push({
        code: g.guard.code,
        field: key,
        reason: g.guard.reason,
        start: g.start,
        end: g.end,
        candidates: [{ value: g.value, label: g.text }]
      })
      candidates.push({ value: g.value, label: g.text })
    }

    if (!validated.length && !guarded.length) {
      const negFieldMatch = text.match(
        new RegExp(`\\b(?:no|without|exclude|omit)\\s+(?:${fieldKeywords(key, spec).map(escapeRegex).join('|')})\\b`, 'i')
      )
      if (negFieldMatch) {
        issues.push({
          code: 'NEGATED_FIELD',
          field: key,
          reason: `Field "${key}" was explicitly excluded or negated`,
          start: negFieldMatch.index,
          end: negFieldMatch.index + negFieldMatch[0].length
        })
      }
    }

    const distinct = []
    const seenVals = new Set()
    for (const m of validated) {
      const valStr = String(m.value)
      if (!seenVals.has(valStr)) {
        seenVals.add(valStr)
        distinct.push(m)
      }
    }

    if (distinct.length === 1 && !guarded.some(g => g.guard.code === 'ALTERNATIVE_OR_RANGE')) {
      const winner = distinct[0]
      defineHiddenProperty(fields, key, winner.value)
      defineHiddenProperty(spans, key, { start: winner.start, end: winner.end, text: winner.text })
    } else if (distinct.length > 1) {
      const cs = distinct.map(m => ({ value: m.value, label: m.text }))
      issues.push({
        code: 'AMBIGUOUS_FIELD_VALUE',
        field: key,
        reason: `Multiple distinct ${spec.type} values found for "${key}"`,
        candidates: cs,
        question: `Which value should be used for "${key}"?`
      })
      candidates.push(...cs)
    } else if (spec.required) {
      issues.push({
        code: 'MISSING_REQUIRED_FIELD',
        field: key,
        reason: `Missing required ${spec.type} field "${key}"`,
        question: `What is the value for "${key}"?`
      })
    }
  }

  if (
    entries.some(([, spec]) => NUMERIC_TYPES.includes(spec.type)) &&
    !Object.keys(fields).some(key => NUMERIC_TYPES.includes(schema[key].type))
  ) {
    for (const qi of quantIssues) {
      const insideNonQuant = nonQuantMentions.some(
        m => qi.start !== undefined && qi.end !== undefined && qi.start >= m.start && qi.end <= m.end
      )
      const duplicateIssue = issues.some(i => i.start === qi.start && i.end === qi.end && i.reason === qi.reason)
      if (!insideNonQuant && !duplicateIssue) {
        issues.push({ code: qi.code || 'QUANTITY_ISSUE', reason: qi.reason, start: qi.start, end: qi.end })
      }
    }
  }

  const resolvedCount = Object.keys(fields).length
  if (!resolvedCount && !issues.length) {
    issues.push({
      code: 'NO_FIELDS_EXTRACTED',
      reason: 'No matching schema fields found in text',
      question: `Provide values for: ${entries.map(([k]) => k).join(', ')}`
    })
  }

  const status = resolvedCount === 0 ? 'unknown' : issues.length > 0 ? 'partial' : 'resolved'
  return {
    status,
    fields,
    spans,
    issues,
    candidates: dedupeCandidates(candidates),
    blocked: null,
    question: issues.find(i => i.question)?.question || (issues.length ? issues[0].reason : null)
  }
}

extract.async = (text, schema, options) => import('./extract-neural.mjs').then(mod => mod.extractAsync(text, schema, options))
extract.create = (schema, options) => import('./extract-neural.mjs').then(mod => mod.createExtractor(schema, options))
