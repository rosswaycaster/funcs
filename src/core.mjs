// Deterministic `funcs/core` utilities (browser-safe ESM, zero node:* imports).
// Importing this module executes zero WASM or model loads.

const cleanText = str => str.trim().toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ')
const stripLeadingArticle = str => cleanText(str).replace(/^(?:the|a|an|my|our|that|this) /, '')

const ORDINALS = [
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth'
]

function shieldQuoted(text) {
  const store = []
  const value = text.replace(/"[^"]*"|“[^”]*”|(?<!\w)'[^'\n]*'/g, match => `\u0001${store.push(match) - 1}\u0002`)
  return {
    value,
    restore: str => str.replace(/\u0001(\d+)\u0002/g, (_, idx) => store[idx])
  }
}

function makeCandidate(entry) {
  const out = {}
  for (const key of ['id', 'index', 'value', 'label', 'score', 'meaning', 'operation', 'after']) {
    if (entry[key] !== undefined) out[key] = entry[key]
  }
  return out
}

function toCandidates(list, items = null) {
  if (!Array.isArray(list)) return []
  return list.map(entry => {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      return makeCandidate(entry)
    }
    if (typeof entry === 'string' && Array.isArray(items)) {
      const idx = items.findIndex(item => item.id === entry)
      return idx >= 0 ? { id: entry, index: idx, label: items[idx].name } : { id: entry }
    }
    return typeof entry === 'number' ? { index: entry } : { value: entry }
  })
}

function dedupeCandidates(candidates) {
  const seen = new Set()
  const out = []
  for (const cand of candidates) {
    const key = JSON.stringify([
      cand.id ?? null,
      cand.index ?? null,
      cand.value ?? null,
      cand.label ?? null,
      cand.meaning ?? null
    ])
    if (!seen.has(key)) {
      seen.add(key)
      out.push(cand)
    }
  }
  return out
}

const makeEnvelope = (status, extra = {}, issues = [], candidates = [], question = null) => ({
  status,
  ...extra,
  issues,
  candidates,
  blocked: null,
  question
})

export function split(text) {
  if (typeof text !== 'string' || text.length > 2000 || /[\u0001-\u0004]/.test(text)) {
    throw TypeError('Use a short instruction')
  }
  const { value, restore } = shieldQuoted(text)
  const safe = value
    .replace(/\b((?:all|every|each|both|everything)\b[^,;.!?\n]*?) but /gi, '$1 except ')
    .replace(/\bbetween\s+[^,;.!?\n]+?\s+and\s+/gi, match => match.replace(/\band\s+$/i, '\u0003 '))
    .replace(/(\d)\.(?=\d)/g, '$1\u0004')

  return safe
    .split(/\s*(?:[,;.!?\n]+|\b(?:and then|and|then|but|after that)\b)\s*/i)
    .map(part => restore(part.trim().replaceAll('\u0003', 'and').replaceAll('\u0004', '.')))
    .filter(Boolean)
}

export function splitClauses(text) {
  const clauses = split(text)
  const question = 'Provide at least one clause or instruction.'
  return clauses.length
    ? makeEnvelope('resolved', { clauses })
    : makeEnvelope(
        'unknown',
        { clauses: [] },
        [{ code: 'EMPTY_INPUT', reason: 'No clauses found', question }],
        [],
        question
      )
}

function checkItems(items) {
  const valid =
    Array.isArray(items) &&
    items.every(
      item =>
        item &&
        typeof item.id === 'string' &&
        item.id.trim() &&
        typeof item.name === 'string' &&
        item.name.trim() &&
        (item.type === undefined || typeof item.type === 'string')
    ) &&
    new Set(items.map(item => item.id)).size === items.length
  if (!valid) {
    throw TypeError('Expected ordered items with unique string id, name and optional type')
  }
}

const normalizeSelection = selection => (Array.isArray(selection) ? selection : [selection].filter(x => x != null))

function selectGroup(noun, items) {
  const key = stripLeadingArticle(noun || 'one')
  if (['one', 'ones', 'item', 'items', 'object', 'objects', 'everything', 'all'].includes(key)) {
    return items
  }
  const words = key.split(' ')
  const lastWord = words.at(-1)
  const typeMatches = items.filter(
    item => item.type && [stripLeadingArticle(item.type), `${stripLeadingArticle(item.type)}s`].includes(lastWord)
  )
  const pool = typeMatches.length ? typeMatches : items
  const descriptors = typeMatches.length || lastWord === 'one' || lastWord === 'ones' ? words.slice(0, -1) : words
  if (!descriptors.length) return pool

  return pool.filter(item => {
    const nameParts = stripLeadingArticle(item.name).split(' ')
    const attrs = Object.entries(item)
      .filter(([k]) => !['id', 'name', 'type'].includes(k))
      .flatMap(([k, v]) => (v === true ? [cleanText(k)] : typeof v === 'string' ? [cleanText(v)] : []))
    return descriptors.every(word => nameParts.includes(word) || attrs.includes(word))
  })
}

function missResult(reason, candidateIds = [], question = null, code = 'UNRESOLVED_TARGET', items = null) {
  const candidates = toCandidates(candidateIds, items)
  const issue = {
    code,
    reason,
    ...(candidates.length ? { candidates } : {}),
    ...(question ? { question } : {})
  }
  return makeEnvelope('unknown', { id: null, reason }, [issue], candidates, question)
}

function rowsResult(rows, items, fallbackReason = 'No matching item') {
  if (rows.length === 1) {
    const idx = items.findIndex(item => item.id === rows[0].id)
    return makeEnvelope('resolved', { id: rows[0].id }, [], [{ id: rows[0].id, index: idx, label: rows[0].name }])
  }
  return missResult(
    rows.length ? 'Which one?' : fallbackReason,
    rows.map(item => item.id),
    rows.length
      ? `Which item did you mean — ${rows.map(item => item.name).slice(0, 5).join(', ')}?`
      : 'Which item should I use?',
    rows.length ? 'AMBIGUOUS_TARGET' : 'UNRESOLVED_TARGET',
    items
  )
}

function resolveReference(text, items, selection, depth = 0) {
  if (depth > 5) return missResult('Reference is too deeply nested')
  const ref = cleanText(text).replace(/[.!?]$/, '')
  if (!ref) return missResult('Missing target', [], 'Which item should I use?')

  const noun = stripLeadingArticle(ref).replace(/^["“']|["”']$/g, '')
  const literal = items.filter(item => stripLeadingArticle(item.name) === noun)
  if (/^["“']/.test(ref)) return rowsResult(literal, items)

  const selectedIds = normalizeSelection(selection)
  const personalRe = /^(it|them|him|her|that|this|this one|that one|his|its|their|these|those|selected|current|selected one|selection|the selection|current selection)$/
  if (personalRe.test(ref) || /^(selected|current|highlighted)( .+)?$/.test(noun)) {
    const kind = noun.replace(/^(selected|current|highlighted) */, '')
    const pool = personalRe.test(ref) || !kind ? items : selectGroup(kind, items)
    return rowsResult(pool.filter(item => selectedIds.includes(item.id)), items, 'No matching selection')
  }

  if (literal.length) return rowsResult(literal, items)

  const recurse = subRef => resolveReference(subRef, items, selection, depth + 1)
  const betweenMatch = noun.match(/^(?:(.+?) )?(?:(?:right|directly) )?between (.+?) and (.+)$/)
  if (betweenMatch) {
    const leftAnchor = recurse(betweenMatch[2])
    const rightAnchor = recurse(betweenMatch[3])
    if (!leftAnchor.id || !rightAnchor.id || leftAnchor.id === rightAnchor.id) {
      return missResult(
        'Need two distinct anchors',
        dedupeCandidates([...(leftAnchor.candidates || []), ...(rightAnchor.candidates || [])]),
        'Which two items define the range?',
        'UNRESOLVED_ANCHOR',
        items
      )
    }
    const [lo, hi] = [leftAnchor, rightAnchor]
      .map(anchor => items.findIndex(item => item.id === anchor.id))
      .sort((a, b) => a - b)
    return rowsResult(selectGroup(betweenMatch[1], items.slice(lo + 1, hi)), items, 'No item between those anchors')
  }

  const nearMatch = noun.match(
    /^(?:(.+?) )?(?:(immediately|just|right|directly) )?(before|after|above|below|preceding|following|next to|to the left of|to the right of) (.+)$/
  )
  if (nearMatch) {
    const anchor = recurse(nearMatch[4])
    if (!anchor.id) {
      return {
        ...anchor,
        reason: `Unresolved anchor: ${nearMatch[4]}`,
        issues: [
          {
            code: 'UNRESOLVED_ANCHOR',
            reason: `Unresolved anchor: ${nearMatch[4]}`,
            candidates: anchor.candidates,
            question: anchor.question
          }
        ]
      }
    }
    const anchorIdx = items.findIndex(item => item.id === anchor.id)
    const isAdjacent = nearMatch[3] === 'next to'
    const delta = /^(before|above|preceding|to the left of)$/.test(nearMatch[3]) ? -1 : 1
    const candidates = isAdjacent
      ? [items[anchorIdx - 1], items[anchorIdx + 1]].filter(Boolean)
      : nearMatch[2]
        ? [items[anchorIdx + delta]].filter(Boolean)
        : delta === 1
          ? items.slice(anchorIdx + 1)
          : items.slice(0, anchorIdx).reverse()
    const hits = selectGroup(nearMatch[1], candidates)
    return rowsResult(isAdjacent ? hits : hits.slice(0, 1), items, 'No matching neighbor')
  }

  const relMatch = noun.match(/^(next|previous|prior|preceding|following)(?: (.+))?$/)
  if (relMatch) {
    const dirPhrase = ['next', 'following'].includes(relMatch[1]) ? ' after ' : ' before '
    return recurse(`${relMatch[2] || 'one'}${dirPhrase}selected`)
  }

  const middleMatch = noun.match(/^(?:middle|center|centre)(?: (.+))?$/)
  if (middleMatch) {
    const pool = selectGroup(middleMatch[1], items)
    const len = pool.length
    return rowsResult(pool.slice(Math.floor((len - 1) / 2), Math.floor(len / 2) + 1), items)
  }

  const ordMatch = noun.match(
    /^(second[ -](?:to[ -])?last|last|penultimate|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|#?\d+(?:st|nd|rd|th)?)(?: (.+))?$/
  )
  const tailMatch = noun.match(/^(.+?) (?:number |#)?(\d+)$/)
  if (ordMatch || tailMatch) {
    const pool = selectGroup(ordMatch ? ordMatch[2] : tailMatch[1], items)
    const word = ordMatch ? ordMatch[1] : tailMatch[2]
    const rank =
      word === 'last'
        ? pool.length - 1
        : word.includes('last') || word === 'penultimate'
          ? pool.length - 2
          : /^#?\d/.test(word)
            ? parseInt(word.replace('#', ''), 10) - 1
            : ORDINALS.indexOf(word)
    return pool[rank]
      ? rowsResult([pool[rank]], items)
      : missResult('Position outside list', [], 'Which item in the list did you mean?')
  }

  if (/^(?:not|either|exclude|except)\b/.test(noun)) {
    return missResult('Clarify the requested item', [], 'Which item should be targeted?', 'NEGATED_OR_ALTERNATIVE_TARGET')
  }
  return rowsResult(selectGroup(noun, items), items)
}

export function resolve(text, items, selection) {
  if (typeof text !== 'string') throw TypeError('Expected string')
  checkItems(items)
  return resolveReference(text, items, selection)
}

export function targets(text, items, selection) {
  if (typeof text !== 'string') throw TypeError('Expected string')
  checkItems(items)
  const ref = stripLeadingArticle(text).replace(/[.!?]$/, '')
  const excludedIds = []
  let pool = []

  const failTargets = (reason, candidateIds = [], question = null, code = 'UNRESOLVED_TARGET') => {
    const candidates = toCandidates(candidateIds, items)
    const issue = {
      code,
      reason,
      ...(candidates.length ? { candidates } : {}),
      ...(question ? { question } : {})
    }
    return makeEnvelope('unknown', { ids: [], excluded: excludedIds, reason }, [issue], candidates, question)
  }

  const selectedGroup = ref.match(/^(?:(?:all|both) (?:the )?)?selected (.+)$/)
  if (selectedGroup && (/s$/.test(selectedGroup[1]) || /^all |^both /.test(ref))) {
    const selectedIds = normalizeSelection(selection)
    if (!selectedIds.length || selectedIds.some(id => !items.some(item => item.id === id))) {
      return failTargets('Check the current selection', [], 'Which selected items should change?')
    }
    const subset = items.filter(item => selectedIds.includes(item.id))
    const chosen = targets((ref.startsWith('both ') ? 'both ' : 'all ') + selectedGroup[1], subset, selectedIds)
    if (chosen.status === 'resolved' && chosen.ids.length !== subset.length && !chosen.excluded.length) {
      return failTargets('Which selected items should change?', selectedIds, 'Which selected items should change?')
    }
    return chosen.status !== 'resolved'
      ? failTargets(chosen.reason, chosen.candidates, chosen.question || 'Which selected items should change?')
      : { ...chosen, candidates: toCandidates(chosen.ids, items) }
  }

  const rangeMatch = ref.match(/^from (.+?) (?:to|through) (.+)$/)
  const allMatch = ref.match(
    /^(?:all|every|both|everything|each)(?: (.*?))?(?: (?:except(?: for)?|but|other than|excluding) (.+))?$/
  )

  if (rangeMatch) {
    const endpoints = rangeMatch.slice(1).map(part => resolveReference(part, items, selection))
    const indices = endpoints.map(res => items.findIndex(item => item.id === res.id))
    if (indices.includes(-1)) {
      return failTargets(
        'Need two unambiguous endpoints',
        dedupeCandidates(endpoints.flatMap(ep => ep.candidates || [])),
        'Which two endpoints define the range?'
      )
    }
    pool = items.slice(Math.min(...indices), Math.max(...indices) + 1)
  } else if (allMatch) {
    const kind = (allMatch[1] || 'items').replace(/^the /, '')
    pool = kind === 'selected' ? items.filter(item => normalizeSelection(selection).includes(item.id)) : selectGroup(kind, items)
    if (/^both(?: |$)/.test(ref) && pool.length !== 2) {
      return failTargets('Expected exactly two matches', pool.map(item => item.id), 'Which two items do you mean?', 'CARDINALITY_MISMATCH')
    }
    if (allMatch[2]) {
      const exceptShielded = shieldQuoted(allMatch[2])
      if (/["“”]|(?<!\w)'/.test(exceptShielded.value)) {
        return failTargets('Check the quotation marks in the exception', [], 'Which items should be excluded?')
      }
      for (const name of exceptShielded.value.split(/\s*(?:,|\band\b)\s*/).map(exceptShielded.restore)) {
        const excludedRef = resolveReference(name, pool, selection)
        if (!excludedRef.id) {
          return failTargets(
            `Unresolved exception: ${name}`,
            excludedRef.candidates,
            excludedRef.question || 'Which item should be excluded?'
          )
        }
        excludedIds.push(excludedRef.id)
      }
      pool = pool.filter(item => !excludedIds.includes(item.id))
    }
  } else {
    const single = resolveReference(text, items, selection)
    if (!single.id) return { ...single, ids: [], excluded: excludedIds }
    pool = items.filter(item => item.id === single.id)
  }

  if (!pool.length) return failTargets('No matching items', [], 'Which items should be targeted?')
  const ids = pool.map(item => item.id)
  return {
    status: 'resolved',
    ids,
    excluded: excludedIds,
    issues: [],
    candidates: toCandidates(ids, items),
    blocked: null,
    question: null
  }
}

export function direction(text) {
  if (typeof text !== 'string') throw TypeError('Expected string')
  const cleaned = cleanText(text)
  const words =
    cleaned.match(
      /\b(?:in front of|behind|left|right|up|down|taller|shorter|wider|narrower|larger|smaller|bigger|higher|lower|faster|slower|clockwise|counterclockwise)\b/g
    ) || []
  const labels = [...new Set(words.map(word => ({ bigger: 'larger', higher: 'up', lower: 'down' }[word] || word)))]
  const unitMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*(%|px|degrees?|°|pixels?|percent)/)
  const amount = unitMatch
    ? {
        value: Number(unitMatch[1]),
        unit: /^p(ix|x)/.test(unitMatch[2]) ? 'px' : /^(%|percent)$/.test(unitMatch[2]) ? '%' : 'degrees'
      }
    : null
  const degree = /\b(?:a little|a bit|slightly|somewhat|gently)\b/.test(cleaned)
    ? 'small'
    : /\b(?:a (?:whole )?lot|much|significantly)\b/.test(cleaned)
      ? 'large'
      : null

  if (/\b(not|never|less|more than)\b|n't\b/.test(cleaned)) {
    const question = 'Which direction did you mean?'
    return makeEnvelope(
      'unknown',
      { direction: null, amount, degree, reason: 'Polarity needs review' },
      [{ code: 'NEGATED_DIRECTION', reason: 'Polarity needs review', question }],
      labels.map(value => ({ value })),
      question
    )
  }
  if (labels.length === 1) {
    return makeEnvelope('resolved', { direction: labels[0], amount, degree }, [], [{ value: labels[0] }])
  }
  const reason = labels.length ? 'Conflicting directions' : 'No direction'
  const question = labels.length ? 'Which single direction should be used?' : 'Which direction should be used?'
  return makeEnvelope(
    'unknown',
    { direction: null, amount, degree, reason },
    [{ code: labels.length ? 'CONFLICTING_DIRECTIONS' : 'NO_DIRECTION', reason, candidates: labels, question }],
    labels.map(value => ({ value })),
    question
  )
}

const LEX_SMALL = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const LEX_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
const LEX_POWER = new Map([['thousand', 1e3], ['million', 1e6], ['billion', 1e9], ['trillion', 1e12]])
const LEX_SCALE = new Map([['k', 1e3], ['m', 1e6], ['mn', 1e6], ['b', 1e9], ['bn', 1e9]])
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
const LEX_CURRENCY = new Map(
  [
    ['dollar dollars buck bucks', '$'],
    ['pound pounds', 'pound'],
    ['euro euros', '€'],
    ['yen', 'yen'],
    ['rupee rupees', '₹'],
    ['yuan', 'yuan'],
    ['peso pesos', 'peso'],
    ['cent cents', 'cent'],
    ['penny pence', 'pence'],
    ['franc francs', 'franc']
  ].flatMap(([keys, sym]) => keys.split(' ').map(k => [k, sym]))
)
for (const code of 'usd cad eur gbp jpy chf inr cny hkd mxn brl krw aud nzd sgd twd rub sek nok dkk zar'.split(' ')) {
  LEX_CURRENCY.set(code, code.toUpperCase())
}
for (const sym of '$£€¥₹₩₽¢') {
  LEX_CURRENCY.set(sym, sym)
}

const LEX_FRACTION = new Map([['half', 0.5], ['quarter', 0.25], ['¼', 0.25], ['½', 0.5], ['¾', 0.75]])
const LEX_TOKEN_RE = /\d+(?:,\d+)*(?:\.\d+)?|\.\d+|\p{L}+|[^\s]/gu
const isArticle = str => str === 'a' || str === 'an'
const isSign = str => str === '-' || str === '−' || str === 'minus' || str === 'negative'
const isDigits = str => /^\d|^\.\d/.test(str)

export function quantities(text) {
  if (typeof text !== 'string') throw TypeError('Expected text')
  if (text.length > 50000) throw RangeError('Read one message at a time')

  const tokens = Array.from(text.matchAll(LEX_TOKEN_RE), match => ({
    s: match[0].toLowerCase(),
    a: match.index,
    b: match.index + match[0].length
  }))
  const tok = i => tokens[i]?.s ?? ''
  const adjacent = i => Boolean(tokens[i + 1]) && tokens[i]?.b === tokens[i + 1].a
  const items = []
  const issues = []

  const spanOf = (i, j) => ({
    text: text.slice(tokens[i].a, tokens[j - 1].b),
    start: tokens[i].a,
    end: tokens[j - 1].b
  })
  const pushIssue = (code, reason, i, j) => issues.push({ code, reason, ...spanOf(i, j) })

  function parseFraction(i) {
    let p = i
    if (isArticle(tok(p))) p++
    if (LEX_FRACTION.has(tok(p))) return [LEX_FRACTION.get(tok(p)), p + 1]
    if (tok(p) === 'three' && tok(p + 1) === 'quarters') return [0.75, p + 2]
    if (/^\d+$/.test(tok(p)) && tok(p + 1) === '/' && /^\d+$/.test(tok(p + 2))) {
      return [Number(tok(p)) / Number(tok(p + 2)), p + 3]
    }
    return undefined
  }

  function parseGroup(i) {
    const frac = parseFraction(i)
    if (frac) return frac

    let num
    let j = i + 1
    if (isDigits(tok(i))) {
      num = Number(tok(i).replaceAll(',', ''))
    } else if (isArticle(tok(i))) {
      num = 1
    } else if (LEX_SMALL.includes(tok(i))) {
      num = LEX_SMALL.indexOf(tok(i))
    } else if (LEX_TENS.indexOf(tok(i)) >= 2) {
      num = 10 * LEX_TENS.indexOf(tok(i))
      const nextPos = tok(j) === '-' ? j + 1 : j
      const digit = LEX_SMALL.indexOf(tok(nextPos))
      if (digit > 0 && digit < 10) {
        num += digit
        j = nextPos + 1
      }
    } else {
      return null
    }

    if (tok(j) === 'hundred') {
      num *= 100
      j++
      const nextPos = tok(j) === 'and' ? j + 1 : j
      if (LEX_SMALL.includes(tok(nextPos))) {
        num += LEX_SMALL.indexOf(tok(nextPos))
        j = nextPos + 1
      } else if (LEX_TENS.indexOf(tok(nextPos)) >= 2) {
        num += 10 * LEX_TENS.indexOf(tok(nextPos))
        j = nextPos + 1
        const subPos = tok(j) === '-' ? j + 1 : j
        const digit = LEX_SMALL.indexOf(tok(subPos))
        if (digit > 0 && digit < 10) {
          num += digit
          j = subPos + 1
        }
      }
    }

    if (tok(j) === 'point') {
      let decStr = ''
      let p = j + 1
      while (LEX_SMALL.indexOf(tok(p)) >= 0 && LEX_SMALL.indexOf(tok(p)) < 10 && decStr.length < 15) {
        decStr += LEX_SMALL.indexOf(tok(p++))
      }
      if (decStr) {
        num += Number(`0.${decStr}`)
        j = p
      }
    }

    return [num, j]
  }

  function parseScalar(i) {
    const first = parseGroup(i)
    if (!first) return null
    let [num, j] = first
    const frac = parseFraction(tok(j) === 'and' ? j + 1 : j)
    if (frac && frac[0] < 1) {
      num += frac[0]
      j = frac[1]
    }
    if (num < 1 && tok(j) === 'of') {
      const targetPos = j + (isArticle(tok(j + 1)) ? 2 : 1)
      if (LEX_CLOCK.has(tok(targetPos)) || LEX_POWER.has(tok(targetPos)) || LEX_CURRENCY.has(tok(targetPos))) {
        j = targetPos
      }
    }

    let total = 0
    let lastPower = Infinity
    while (LEX_POWER.has(tok(j)) && LEX_POWER.get(tok(j)) < lastPower) {
      lastPower = LEX_POWER.get(tok(j++))
      total += num * lastPower
      num = 0
      const nextPos = tok(j) === 'and' ? j + 1 : j
      if (isArticle(tok(nextPos)) || isDigits(tok(nextPos))) break
      const nextGroup = parseGroup(nextPos)
      if (!nextGroup) break
      ;[num, j] = nextGroup
    }
    return [total + num, j]
  }

  function parseMention(i) {
    let j = i
    let sign = 1
    let unit = null
    let conflict

    if (isSign(tok(j))) {
      sign = -1
      j++
    }
    if (['us', 'au', 'ca', 'nz', 'hk', 'sg'].includes(tok(j)) && tok(j + 1) === '$' && adjacent(j)) {
      unit = `${tok(j).toUpperCase()}D`
      j += 2
    } else if (LEX_CURRENCY.has(tok(j)) && (tok(j).length === 1 || LEX_CURRENCY.get(tok(j)) === tok(j).toUpperCase())) {
      unit = LEX_CURRENCY.get(tok(j++))
    }
    if (isSign(tok(j))) {
      if (sign < 0) conflict = 'conflicting signs'
      sign = -1
      j++
    }

    const begin = j
    const scalar = parseScalar(j)
    if (!scalar) return null

    let [num, end] = scalar
    let kind = 'number'
    j = end

    if (tok(j) === '-' && LEX_CLOCK.has(tok(j + 1))) j++
    if (
      isArticle(tok(begin)) &&
      j === begin + 1 &&
      !LEX_CLOCK.has(tok(j)) &&
      !(LEX_CURRENCY.has(tok(j)) && tok(j).length > 1 && LEX_CURRENCY.get(tok(j)) !== tok(j).toUpperCase() && !parseScalar(j + 1)) &&
      tok(j) !== 'dozen'
    ) {
      return null
    }

    if (LEX_SCALE.has(tok(j)) && (unit || LEX_CURRENCY.has(tok(j + 1)) || (tok(j) === 'k' && adjacent(j - 1)))) {
      num *= LEX_SCALE.get(tok(j++))
    }

    if (LEX_CURRENCY.has(tok(j))) {
      const other = LEX_CURRENCY.get(tok(j++))
      const validPairs = {
        $: ['USD', 'CAD', 'AUD', 'HKD', 'NZD', 'SGD', 'TWD'],
        '£': ['GBP', 'pound'],
        '€': ['EUR'],
        '¥': ['JPY', 'CNY', 'yen', 'yuan'],
        '₹': ['INR'],
        '₩': ['KRW'],
        '₽': ['RUB']
      }
      if (!unit || unit === other || validPairs[unit]?.includes(other)) {
        unit = other
      } else if (!validPairs[other]?.includes(unit)) {
        conflict = 'conflicting currency markers'
      }
    }

    if (unit) {
      kind = 'money'
      if (['$', '€', 'pound'].includes(unit)) {
        const sub = parseScalar(tok(j) === 'and' ? j + 1 : j)
        if (
          sub &&
          sub[0] >= 0 &&
          sub[0] < 100 &&
          ((['cent', 'cents'].includes(tok(sub[1])) && unit !== 'pound') ||
            (unit === 'pound' && tok(sub[1]) === 'pence'))
        ) {
          num += sub[0] / 100
          j = sub[1] + 1
        }
      }
    } else {
      if ((num === 0.5 || num === 0.25) && isArticle(tok(j)) && LEX_CLOCK.has(tok(j + 1))) j++
      if (LEX_CLOCK.has(tok(j))) {
        kind = 'duration'
        unit = 's'
        let factor = LEX_CLOCK.get(tok(j++))
        num *= factor
        for (let k = 0; k < 6; k++) {
          const next = parseScalar(['and', ','].includes(tok(j)) ? j + 1 : j)
          if (!next) break
          const nextTok = tok(next[1])
          const lowerFactor = LEX_CLOCK.get(nextTok) ?? (nextTok === 'm' && factor >= 3600 ? 60 : undefined)
          if (lowerFactor && lowerFactor < factor) {
            factor = lowerFactor
            num += next[0] * factor
            j = next[1] + 1
          } else if (tok(j) === 'and' && next[0] < 1 && !lowerFactor && !LEX_CURRENCY.has(nextTok)) {
            num += next[0] * factor
            j = next[1]
            break
          } else {
            break
          }
        }
      } else if (tok(j) === '%' || tok(j) === 'percent' || (tok(j) === 'per' && tok(j + 1) === 'cent')) {
        kind = 'percent'
        unit = '%'
        j += tok(j) === 'per' ? 2 : 1
      } else if (tok(j) === 'dozen') {
        num *= 12
        j++
      }
    }

    return { j, kind, value: sign * num, unit, begin, conflict }
  }

  for (let i = 0; i < tokens.length; ) {
    const s = tok(i)
    if (
      /^\d+$/.test(s) &&
      [':', '/', '-'].includes(tok(i + 1)) &&
      /^\d+$/.test(tok(i + 2)) &&
      adjacent(i) &&
      adjacent(i + 1) &&
      (tok(i + 1) !== '/' || tok(i + 3) === '/' || Number(s) >= Number(tok(i + 2)))
    ) {
      let j = i + 3
      while ([':', '/', '-'].includes(tok(j)) && /^\d+$/.test(tok(j + 1))) j += 2
      pushIssue('FORMAT_CONTEXT', 'clock, date or range needs context', i, j)
      i = j
      continue
    }

    const parsed = parseMention(i)
    if (!parsed) {
      if (['several', 'few', 'some', 'couple', 'many'].includes(s) && LEX_CLOCK.has(tok(i + 1))) {
        pushIssue('VAGUE_AMOUNT', 'no exact amount', i, i + 2)
      }
      i++
      continue
    }

    let { j, kind, value, unit, begin } = parsed
    if (parsed.conflict) {
      pushIssue('CONFLICTING_MARKERS', parsed.conflict, i, j)
    } else if (tok(begin).includes(',') && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(tok(begin))) {
      pushIssue('NUMBER_FORMAT', 'check decimal and grouping separators', i, j)
    } else if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
      pushIssue('RANGE_OVERFLOW', 'value outside numeric range', i, j)
    } else if (unit === 'pound' && tok(j - 1) !== 'pence') {
      pushIssue('AMBIGUOUS_UNIT', 'pounds could express weight or currency', i, j)
    } else if (tok(j) === 'm' || tok(j) === 'mo' || /^months?$|^years?$/.test(tok(j))) {
      pushIssue('AMBIGUOUS_UNIT', 'ambiguous unit or calendar interval', i, ++j)
    } else if ((adjacent(j - 1) && /^\p{L}/u.test(tok(j))) || (i > 0 && adjacent(i - 1) && /^\p{L}/u.test(tok(i - 1)))) {
      pushIssue('UNSUPPORTED_UNIT', 'attached or unsupported unit', i, adjacent(j - 1) && /^\p{L}/u.test(tok(j)) ? ++j : j)
    } else if (tok(j) === '.' && isDigits(tok(j + 1)) && adjacent(j) && adjacent(j - 1)) {
      pushIssue('NUMBER_FORMAT', 'check number format', i, (j += 2))
    } else {
      const item = { kind, value, unit, ...spanOf(i, j) }
      if (kind === 'money' && ['each', 'apiece'].includes(tok(j))) item.rate = tok(j)
      items.push(item)

      if (['not', 'never', 'no', 'instead'].includes(tok(i - 1)) || (tok(i - 2) === 'do' && tok(i - 1) === "n't")) {
        pushIssue('NEGATED_QUANTITY', 'check negation or correction', i - 1, j)
      }
      if (['less', 'more', 'fewer', 'greater'].includes(tok(i - 2)) && tok(i - 1) === 'than') {
        pushIssue('BOUNDED_QUANTITY', 'bound, not an exact assertion', i - 2, j)
      }
      if (
        ['about', 'around', 'roughly', 'approximately', 'under', 'over', 'nearly', 'almost', 'below', 'above', 'within', '~', '>', '<'].includes(
          tok(i - 1)
        )
      ) {
        pushIssue('QUALIFIED_QUANTITY', 'qualified amount, not an exact assertion', i - 1, j)
      }
      if (['to', 'or', '–', '—', '-'].includes(tok(j)) && parseMention(j + 1)) {
        pushIssue('RANGE_OR_ALTERNATIVE', 'alternatives or range', i, parseMention(j + 1).j)
        j++
      }
    }
    i = j
  }

  if (!items.length && !issues.length) {
    const question = 'Provide a single exact quantity.'
    return {
      status: 'unknown',
      items,
      issues: [{ code: 'NO_QUANTITY', reason: 'no supported quantity found', question }],
      candidates: [],
      blocked: null,
      question
    }
  }
  return {
    status: items.length ? (issues.length ? 'partial' : 'resolved') : 'unknown',
    items,
    issues,
    candidates: items.map(item => ({ value: item.value, label: item.text })),
    blocked: null,
    question: issues.length ? issues[0].reason : null
  }
}

export function normalizeQuantity(text, kind) {
  if (!['duration', 'money', 'number', 'percent'].includes(kind)) {
    throw TypeError('Expected duration, money, number or percent')
  }
  if (typeof text !== 'string') throw TypeError('Expected text')

  const { status, items, issues } = quantities(text)
  const first = items[0]
  if (status === 'resolved' && items.length === 1 && first.kind === kind && first.text === text.trim()) {
    return makeEnvelope('resolved', { value: first.value, unit: first.unit }, [], [{ value: first.value, label: first.text }])
  }

  const reason =
    issues[0]?.reason ||
    (items.length !== 1 ? 'expected a single amount' : first.kind !== kind ? `expected ${kind}` : 'unread text remains')
  const candidates = items.map(item => ({ value: item.value, label: item.text }))
  const question = `Provide a single exact ${kind} value.`
  return makeEnvelope(
    'unknown',
    { value: null, unit: null, reason, items },
    [{ code: 'NORMALIZE_QUANTITY_FAILED', reason, ...(candidates.length ? { candidates } : {}), question }],
    candidates,
    question
  )
}

function validateSteps(steps) {
  if (!steps.length || steps.some(fn => typeof fn !== 'function')) {
    throw TypeError('Expected one or more step functions')
  }
}

function isResult(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val) && typeof val.status === 'string')
}

function mergeIssues(acc, next) {
  if (!Array.isArray(next) || !next.length) return acc
  const seen = new Set(acc.map(i => JSON.stringify(i)))
  const out = [...acc]
  for (const item of next) {
    const k = JSON.stringify(item)
    if (!seen.has(k)) {
      seen.add(k)
      out.push(item)
    }
  }
  return out
}

function finalizeResult(res, accumulatedIssues, sawPartial) {
  if (!isResult(res)) return res
  const issues = mergeIssues(accumulatedIssues, res.issues)
  const status =
    sawPartial && (res.status === 'resolved' || res.status === 'ready')
      ? 'partial'
      : res.status
  return {
    ...res,
    status,
    issues,
    candidates: Array.isArray(res.candidates) ? res.candidates : [],
    blocked: res.blocked ?? null,
    question: res.question ?? (issues.find(i => i.question)?.question || issues[0]?.reason || null)
  }
}

export function pipe(...steps) {
  validateSteps(steps)
  return function runPipe(initial) {
    let current = initial
    let accumulatedIssues = []
    let sawPartial = false

    for (const step of steps) {
      current = step(current)
      if (isResult(current)) {
        accumulatedIssues = mergeIssues(accumulatedIssues, current.issues)
        if (current.status === 'unknown' || current.status === 'unavailable' || current.status === 'escalate') {
          return finalizeResult(current, accumulatedIssues, false)
        }
        if (current.status === 'partial') {
          sawPartial = true
          current = { ...current, issues: accumulatedIssues }
        }
      }
    }
    return finalizeResult(current, accumulatedIssues, sawPartial)
  }
}

export function compose(...steps) {
  validateSteps(steps)
  return pipe(...steps.slice().reverse())
}
