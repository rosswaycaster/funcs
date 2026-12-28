// Second look at existing Classic proposals. Keep the model's scores
// intact so escalation, diagnostics and explicitly chosen cutoffs still work.
import { extract } from './extract.mjs'
import { escapeRegex, fieldKeywords } from './guard.mjs'

const nonRecord = /\b(?:example|sample|template|demo|mock(?:up)?|dummy|placeholder|fictional|hypothetical|training|translate|translating|sandbox|pretend|tutorial|what if|what would|disregard|wrong chat|retract|strike that|do not (?:process|extract|record))\b/i
const tentative = /\b(?:maybe|perhaps|possibly|roughly|about|around|approximately|either|uncertain|unsure|might|tentative|probably)\b/i
const revision = /\b(?:actually|correction|corrected|replace|instead|scratch that|never mind|on second thought|i meant|i mean|ignore|sorry|forget|wait no)\b/gi

export function recoveryContext(text, neural, presenceMin, isBlocked) {
  if (nonRecord.test(text)) return
  const { flatFields, candidates, fieldPresenceProbs: presence } = neural
  if (!presence || !candidates.length || neural.windows > 8) return
  const revisionAt = Array.from(text.matchAll(revision)).at(-1)?.index ?? -1
  const tops = flatFields.map(() => -Infinity)
  const eligible = candidates.filter(c => c.scopeProbs[0] >= 0.8 &&
    validBoundary(text, c, revisionAt) && !isBlocked(c))
  for (const c of eligible) {
    for (let i = 0; i < tops.length; i++) tops[i] = Math.max(tops[i], c.fieldLogits[i])
  }
  const support = tops.filter((v, i) => v >= 2 && presence[i] >= presenceMin).length
  // An action explicitly requested by the schema can also be a negation
  // word. Keep negated requests and corrections subject to the original rules.
  const action = flatFields.some(f => !f.arrayRoot && f.spec.type === 'enum' &&
    f.spec.values.some(v => v.toLowerCase() === 'cancel'))
  const guardText = action && revisionAt < 0 &&
    !/\b(?:no|not|never|don['’]t|cannot|can['’]t|won['’]t|without|avoid|if|should|unless)\b[^.,;\n]*\bcancel\b/i.test(text)
    ? text.replace(/\bcancel\b(?!\s+(?:that|it|this|all|the above)\b)/gi, '      ')
    : text
  return { support, tops, eligible, revisionAt, guardText }
}

function validBoundary(text, c, revisionAt) {
  return c.start > revisionAt &&
    !(/\w/.test(text[c.start - 1] || '') && /^\w/.test(c.text)) &&
    !(/\w/.test(text[c.end] || '') && /\w$/.test(c.text)) &&
    !tentative.test(text.slice(Math.max(0, c.start - 50), c.end).split(/[,;.](?!\d)|\n/).at(-1))
}

// Compete in both directions. For a repeated field, only overlapping
// proposals compete. Another occurrence can belong to a different item.
export function recoverProposals(text, neural, ctx, presenceMin, cutoffs) {
  const picks = new Map()
  if (ctx.support < 2) return picks
  const { flatFields, fieldPresenceProbs: presence } = neural
  for (const c of ctx.eligible) {
    if (c.boundaryScore < -2) continue
    const scores = c.fieldLogits
    const score = Math.max(...scores)
    const i = scores.indexOf(score)
    const { arrayRoot: list, isPrimitiveArray, spec } = flatFields[i]
    if (isPrimitiveArray || (list && c.boundaryScore <= 0)) continue
    if (['number', 'money'].includes(spec.type) &&
      (!/\d/.test(c.text) || /\d[\s\S]*[^\d.,]\s*\d/.test(c.text))) continue
    if (presence[i] >= presenceMin && c.fieldProbs[i] >= cutoffs[i]) continue
    if (score < -14 || (!list && score < ctx.tops[i])) continue
    let gap = Infinity
    for (let j = 0; j < scores.length; j++) if (j !== i) gap = Math.min(gap, score - scores[j])
    if (gap < 1) continue
    let lead = Infinity
    for (const other of ctx.eligible) {
      if (other === c || (list && (other.start >= c.end || other.end <= c.start))) continue
      if (!list && other.text === c.text) continue
      lead = Math.min(lead, score - other.fieldLogits[i])
    }
    if (lead < 0.5) continue
    // A clear winner with strong boundaries can compensate for a weak
    // field score. When presence is weak require a positive model score.
    const evidence = Math.min(4, c.boundaryScore / 2) + Math.min(3, gap / 2) + Math.min(3, lead)
    const weak = presence[i] < presenceMin
    if (weak && (score < 1 || (presence[i] < 0.02 && (score < 5 || evidence < 5)))) continue
    // Strong presence can corroborate an otherwise marginal scalar.
    const presenceBonus = !list && presence[i] > 0.5
      ? Math.min(4, Math.log(presence[i] / (1 - presence[i])))
      : 0
    if (score + evidence + presenceBonus < (list ? -1 : -2) || (score < -5 && c.boundaryScore < 1)) continue
    picks.set(c, i)
  }
  return picks
}

// Locate a unique value explicitly tied to a schema label. The caller
// checks scope, type constraints and conflicts before filling a missing slot.
function labeledValue(text, field) {
  const { key, spec } = field
  const labels = fieldKeywords(key, spec).sort((a, b) => b.length - a.length)
  if (!labels.length) return
  let pattern
  if (spec.type === 'boolean') {
    const words = labels.flatMap(label => [label, label.replace(/ (?:needed|required|available|enabled)$/, '')])
    const cue = [...new Set(words)].sort((a, b) => b.length - a.length).map(escapeRegex).join('|')
    const prefix = String.raw`(?:no |not |never |without |do not |don['’]t |haven['’]t |hasn['’]t |un)`
    const answer = String.raw`(?:true|false|yes|no|0|1|needed|required|available|enabled|disabled|requested|confirmed|exists|on|off)`
    pattern = new RegExp(String.raw`\b(${prefix})?(${cue})\b(?:[ \t]*(?:[:=?]|is|was)?[ \t]*((?:not )?${answer})\b)?`, 'gi')
  } else {
    const cue = labels.map(escapeRegex).join('|')
    const number = String.raw`[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`
    const unit = spec.type === 'money' ? String.raw`(?:[A-Z]{3}\s+|[$€£¥₹]\s*)?` : ''
    pattern = new RegExp(String.raw`\b(?:${cue})\b\s*(?:[:=]|is|of|due|paid|to|came to)?\s*(${unit}${number})(?![\w%]|[.,/-]\d)`, 'gi')
  }
  const matches = [...text.matchAll(pattern)]
  if (matches.length !== 1) return
  const m = matches[0]
  const raw = spec.type === 'boolean' ? m[0] : m[1]
  const start = m.index + m[0].lastIndexOf(raw)
  const span = { text: raw, start, end: start + raw.length }
  if (spec.type !== 'boolean') {
    // Avoid silently dropping a trailing unit or a range endpoint.
    if (/^[ \t]*(?:%|[–—/\-][ \t]*(?:[A-Z]{3}\s*)?[$€£¥₹]?\d)/.test(text.slice(span.end))) return
    if (spec.type === 'money') {
      const currency = text.slice(span.end).match(/^[ \t]+[A-Z]{3}\b/)
      if (currency) {
        if (/^[A-Z$€£¥₹]/i.test(span.text)) return
        span.end += currency[0].length
        span.text = text.slice(span.start, span.end)
      }
    }
    return { span }
  }
  const value = !m[1] && !/^(?:0|false|no|not|disabled|off)\b/i.test(m[3] || '')
  const suffix = text.slice(span.end)
  if (/^[ \t]*[:=?]|^[^.;\n]*\?/.test(suffix) ||
      /^[ \t]*(?:is |was )?(?:unknown|uncertain|pending|undecided|maybe|not|yet)\b/i.test(suffix)) return
  if (value && /\b(?:not|no|never|without|pending|if|unless|whether|is it|might be|will be|to be)\b[^.;,\n]*$/i.test(text.slice(Math.max(0, start - 44), start))) return
  if (value && !m[3] && !/\b(?:needed|required|available|enabled|requested|confirmed|exists|paid|settled|rush|urgent|expedited)\b/i.test(raw) &&
      !/\b(?:please|need to|must)\s+$/i.test(text.slice(0, start))) return
  return { span, value }
}

export function literalValue(text, field, flatFields) {
  const { key, spec } = field
  if (spec.type !== 'enum') {
    const labels = fieldKeywords(key, spec)
    if (flatFields.some(f => f !== field && fieldKeywords(f.key, f.spec).some(v => labels.includes(v)))) return
  }
  if (['boolean', 'money', 'number'].includes(spec.type)) return labeledValue(text, field)
  if (!['date', 'enum', 'string', 'url', 'email'].includes(spec.type)) return
  if (!['enum', 'string'].includes(spec.type) && flatFields.some(f => f !== field && f.spec.type === spec.type)) return
  if (spec.type === 'string') {
    const examples = String(spec.description || '').split(/\bsuch as\s+/i)[1]
    if (examples && !spec.pattern) {
      const options = examples.split(/,\s*(?:or )?| or /).map(s => s.trim()).filter(s => s.length >= 3)
      const patterns = options.map(s => escapeRegex(s).replace(/\d+$/, '\\d+'))
      if (patterns.length) {
        const matches = [...text.matchAll(new RegExp('\\b(?:' + patterns.join('|') + ')\\b', 'gi'))]
        if (matches.length === 1) {
          const { 0: value, index: start } = matches[0]
          return { value, span: { start, end: start + value.length, text: value } }
        }
      }
    }
  }
  const r = extract(text, { [key]: spec })
  if (spec.type === 'string' && !spec.pattern && !r.issues.some(i => i.code !== 'MISSING_REQUIRED_FIELD' &&
      i.code !== 'NO_FIELDS_EXTRACTED' && i.code !== 'REQUIRES_ASYNC_SEMANTIC') && r.fields[key] == null) {
    // Only accept implicit separators for a recognizable role and value shape.
    const labels = fieldKeywords(key, spec)
    const desc = String(spec.description || '')
    const isId = /\b(?:identifier|id)\b/i.test(desc) || /Id$/.test(key)
    const isName = /\bname\b/i.test(desc) || /Name$/.test(key)
    if (isId || isName) {
      const cue = labels.map(v => v.replace(/ (id|number|name)$/, '')).filter(v => v.length > 2)
        .map(escapeRegex).join('|')
      if (!cue) return
      const pattern = new RegExp(String.raw`\b(?:${cue})\b[ \t]+(?:#\s*)?`, 'gi')
      const found = []
      for (const hit of text.matchAll(pattern)) {
        const start = hit.index + hit[0].length
        const match = text.slice(start).match(isId
          ? /^(?=[\w./-]*\d)[A-Z0-9]+(?:[-/_][A-Z0-9]+)*(?![\w/-])/
          : /^\p{Lu}[\p{L}’'-]+(?:[ \t]+\p{Lu}[\p{L}’'-]+){1,3}(?![\w'-])/u)
        if (match) found.push({ start, end: start + match[0].length, text: match[0] })
      }
      if (found.length === 1) return { value: found[0].text, span: found[0] }
    }
  }
  const value = r.fields[key]
  if (value == null || r.issues.length) return
  if (spec.type === 'enum' && flatFields.some(f => f !== field && f.spec.type === 'enum' && f.spec.values.some(v => v.toLowerCase() === value.toLowerCase()))) return
  const span = r.spans[key]
  if (spec.type === 'string' && /[|:=]/.test(span.text)) return
  if (['date', 'email', 'url'].includes(spec.type)) {
    const prefix = text.slice(Math.max(0, span.start - 60), span.start)
    const role = prefix.match(/\b(\w+)\s+(date|email|url)\s*[:=]\s*$/i)
    if (role && !fieldKeywords(key, spec).includes((role[1] + ' ' + role[2]).toLowerCase())) return
  }
  return { value, span }
}

function overlaps(span, tree) {
  if (!tree || typeof tree !== 'object') return false
  if (typeof tree.start === 'number' && typeof tree.text === 'string') {
    if (span.start >= tree.end || tree.start >= span.end) return false
    // A currency code can identify the currency and be part of a price.
    const [short, long] = span.text.length < tree.text.length ? [span, tree] : [tree, span]
    return !(/^[A-Z]{3}$/.test(short.text) && /^(?:[A-Z]{3}\s+[-+\d.,]+|[-+\d.,]+\s+[A-Z]{3})$/.test(long.text))
  }
  return Object.values(tree).some(child => overlaps(span, child))
}

export function canFill(text, span, ctx, spans) {
  return validBoundary(text, span, ctx.revisionAt) && !overlaps(span, spans)
}
