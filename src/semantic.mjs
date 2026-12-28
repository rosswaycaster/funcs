// Browser-safe & Node-safe semantic intent routing (`intent()` and `intent.create()`).
// Supports contrast/guard/cross modes, `.func` v1 cartridges, and bounded `.mem.func`
// fast-weight learning (`~19 us` per update).

import {
  analyzeNegationAndExclusions,
  applyNeuroSymbolicGuards,
  computeEliminatedMask,
  computeEntropyStats,
  detectSemanticContradiction,
  dotProduct,
  intentConflict,
  projectFmemVector,
  remapFmemMatrix,
  splitCorrectionFocus
} from './guard.mjs'
import { computeFmemCompatHash, encodeFmem, parseFmem } from './fmem.mjs'
import { isIntentHead, readIntentHead, rejectionKey } from './intent-head.mjs'
import { MANIFEST, getConfig, resolveBinaryResource, resolveModelAssets } from './models.mjs'
import { inspectPltc } from './pltc-v2.mjs'
import { buildOrthonormalMatrix } from './utils.mjs'

const DEFAULT_WASM_URL = import.meta.funcsNative ? null : new URL('../assets/fnc2_kernel.wasm', import.meta.url).href

const engineCache = new Map()
const embeddingCache = new WeakMap()

const calibrateCosine = cosine => Math.max(-1, Math.min(1, (cosine - 0.30) * (32 / 55) + 0.60))

function softmaxWithNone(logits, noneLogit) {
  const count = logits.length
  let maxVal = noneLogit
  for (let i = 0; i < count; i++) {
    if (logits[i] > maxVal) maxVal = logits[i]
  }
  const exps = new Float64Array(count)
  let sum = Math.exp(Math.max(noneLogit - maxVal, -60))
  for (let i = 0; i < count; i++) {
    exps[i] = Math.exp(Math.max(logits[i] - maxVal, -60))
    sum += exps[i]
  }
  const inv = sum > 0 ? 1 / sum : 1 / (count + 1)
  const probs = new Array(count)
  for (let i = 0; i < count; i++) {
    probs[i] = exps[i] * inv
  }
  return { probs, pNone: Math.exp(Math.max(noneLogit - maxVal, -60)) * inv }
}

export async function loadIntentBackend(cfg = {}) {
  if (import.meta.funcsNative) return { kind: 'engine', engine: globalThis.funcsNative.intent() }
  if (cfg.backend && typeof cfg.backend.intent === 'function' && typeof cfg.backend.closest === 'function') {
    return { kind: 'backend', backend: cfg.backend }
  }

  const globalCfg = getConfig()
  const wasmUrl = cfg.wasmUrl || DEFAULT_WASM_URL
  const explicitModelUrl = cfg.modelUrl || cfg.assetUrl || null
  const explicitVocabUrl = cfg.vocabUrl || null
  const hasExplicitModel = Boolean(cfg.modelBytes || explicitModelUrl)

  const mirrorKey = (globalCfg.mirrors || []).join(',')
  const cacheKey = hasExplicitModel
    ? `explicit:${wasmUrl}|${explicitModelUrl || 'bytes'}|${explicitVocabUrl || 'default'}`
    : `manifest:intent:${globalCfg.modelDir || globalCfg.modelBaseUrl || mirrorKey}:${wasmUrl}`

  if (engineCache.has(cacheKey)) {
    return { kind: 'engine', engine: await engineCache.get(cacheKey) }
  }

  const promise = (async () => {
    const { createFnc2Engine } = await import('./fnc2.mjs')
    let engineOpts
    if (hasExplicitModel) {
      let vocabText = cfg.vocabText
      let tokenizerJson = cfg.tokenizerJson
      if (vocabText === undefined && tokenizerJson === undefined && !explicitVocabUrl) {
        const assets = await resolveModelAssets('intent', {
          onProgress: cfg.onProgress,
          signal: cfg.signal
        })
        vocabText = assets.vocabBytes ? new TextDecoder().decode(assets.vocabBytes) : undefined
      }
      engineOpts = {
        wasmUrl,
        modelBytes: cfg.modelBytes,
        modelUrl: explicitModelUrl || undefined,
        vocabText,
        tokenizerJson,
        vocabUrl: explicitVocabUrl || undefined
      }
    } else {
      const assets = await resolveModelAssets('intent', {
        onProgress: cfg.onProgress,
        signal: cfg.signal
      })
      engineOpts = {
        wasmUrl,
        modelBytes: assets.modelBytes,
        vocabText: assets.vocabBytes ? new TextDecoder().decode(assets.vocabBytes) : undefined
      }
    }
    const engine = await createFnc2Engine(engineOpts)
    embeddingCache.set(engine, new Map())
    return engine
  })()

  engineCache.set(cacheKey, promise)
  try {
    return { kind: 'engine', engine: await promise }
  } catch (err) {
    engineCache.delete(cacheKey)
    throw err
  }
}

function getCachedEmbedding(engine, text) {
  let cache = embeddingCache.get(engine)
  if (!cache) {
    cache = new Map()
    embeddingCache.set(engine, cache)
  }
  let vec = cache.get(text)
  if (!vec) {
    vec = engine.embed(text, { pooling: 'mean' })
    if (cache.size > 512) cache.clear()
    cache.set(text, vec)
  }
  return vec
}

function normalizeOptions(options, extraDisabled = []) {
  const hasObjects = Array.isArray(options) && options.some(opt => opt && typeof opt === 'object')
  const items = (options || []).map((opt, idx) => {
    if (typeof opt === 'string') {
      return { id: `cmd_${idx}`, label: opt, disabled: false, description: '' }
    }
    if (opt && typeof opt === 'object') {
      return {
        id: opt.id !== undefined ? String(opt.id) : `cmd_${idx}`,
        hasId: opt.id !== undefined,
        label: String(opt.label ?? opt.name ?? opt.id ?? '').trim(),
        disabled: Boolean(opt.disabled),
        description: String(opt.description || '')
      }
    }
    return { id: `cmd_${idx}`, label: '', disabled: false, description: '' }
  })
  const disabledSet = new Set(Array.isArray(extraDisabled) ? extraDisabled : [])
  items.forEach((item, idx) => {
    if (item.disabled) disabledSet.add(idx)
  })
  return {
    hasObjects,
    items,
    labels: items.map(item => item.label),
    disabled: [...disabledSet].sort((a, b) => a - b)
  }
}

const skipResult = (code, reason, extra = {}) => ({
  status: 'unknown',
  route: 'clarify',
  value: null,
  index: null,
  blocked: null,
  reason,
  issues: [{ code, reason, question: extra.question || 'Clarify.' }],
  candidates: [],
  question: extra.question || 'Clarify.',
  ranked: [],
  ...extra
})

const toCandidates = ranked =>
  ranked.slice(0, 5).map(item => ({
    index: item.index,
    value: item.value,
    label: item.value,
    score: item.score
  }))

function validateChoiceArgs(query, options, disabled = [], maxOptions = 32) {
  if (
    typeof query !== 'string' ||
    query.length > 500 ||
    !Array.isArray(options) ||
    options.length > maxOptions ||
    !options.every(s => typeof s === 'string' && s.trim() && s.length <= 240)
  ) {
    throw TypeError(`Pass short text and <= ${maxOptions} labels`)
  }
  if (!Array.isArray(disabled) || !disabled.every(i => Number.isInteger(i) && i >= 0 && i < options.length)) {
    throw RangeError('Invalid disabled indices')
  }
  if (!query.trim() || !options.length) {
    return skipResult('EMPTY_INPUT', 'Supply text and choices', { question: 'Provide request and choices.' })
  }
  if (new Set(options.map(x => x.trim().toLowerCase())).size !== options.length) {
    return skipResult('DUPLICATE_CHOICES', 'Duplicate choices', { question: 'Provide distinct choices.' })
  }
  if ([query, ...options].some(x => /<\|.*?\|>/.test(x))) {
    return skipResult('CONTROL_TOKEN', 'Unsupported control token')
  }
  return null
}

async function scoreViaBackend(backend, query, labels) {
  const res = await backend.closest(query, labels)
  if (!res || !Array.isArray(res.ranked) || res.ranked.length !== labels.length) {
    throw new RangeError(res?.reason || 'Empty score vector')
  }
  const scores = new Array(labels.length)
  for (const item of res.ranked) {
    if (!Number.isInteger(item.index) || item.index < 0 || item.index >= labels.length || !Number.isFinite(item.score)) {
      throw new RangeError('Invalid score entry')
    }
    scores[item.index] = item.score
  }
  if (scores.some(val => !Number.isFinite(val))) {
    throw new RangeError('Incomplete score vector')
  }
  return scores
}

const STOP_TERMS = new Set(
  'the a is an to my it and for in please this at are can let you of me that i be her him his their them from out on off into onto with'.split(' ')
)
const normalizeLabel = label => label.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim()
const contentTerms = str => (str.toLowerCase().match(/[0-9a-z]+/g) || []).filter(w => !STOP_TERMS.has(w))
const stemTerm = word => word.replace(/(?:ing|ed|es|s)$/, '').replace(/([a-z])\1$/, '$1')

function isolatePositiveClause(query) {
  let clean = query.trim()
  const keepMatch = clean.match(/^keep\b.+?\bbut\s+(.+)$/i)
  if (keepMatch) clean = keepMatch[1].trim()

  const corrMatch = clean.match(
    /^.*?\b(?:no wait|wait,?\s*no|actually,?\s*no|actually|scratch that|i meant|i mean|on second thought|never mind|nevermind)[,:;\s]+(.+)$/i
  )
  if (corrMatch) clean = corrMatch[1].trim()

  for (let pass = 0; pass < 3; pass++) {
    const stripped = clean
      .replace(/^(?:wait|hold on|hang on|oops|actually|no|sorry|correction|i meant|i mean|on second thought)[,;\s]+/i, '')
      .trim()
    if (stripped === clean || !stripped) break
    clean = stripped
  }

  const negPivot = clean.match(
    /(?:\b(?:don't|do not|never|not|no|forget|skip|ignore|disregard|avoid|instead of|rather than)\b[^.!?]*?)(?:[,;.!]\s*|\s+\b(?:but|just|instead)\s+)(.+)$/i
  )
  if (negPivot && negPivot[1].trim()) {
    clean = negPivot[1].replace(/^(?:just|but|instead|please)\s+/i, '').trim()
  }

  const trailPivot = clean.match(/^(.{3,}?)(?:,?\s+)(?:instead of|rather than|not|except|but don't|instead of)\b.+$/i)
  if (trailPivot && trailPivot[1].trim()) {
    clean = trailPivot[1].trim()
  }

  return clean.replace(/\s+(?:instead|please)$/i, '').trim() || query
}

function extractBannedClauses(query) {
  const clauses = []
  const retractMatch = query.match(
    /^(.+?)[,;.!?\s]+\b(?:no wait|wait,?\s*no|actually,?\s*no|actually|scratch that|i meant|on second thought)\b/i
  )
  if (retractMatch && retractMatch[1].trim()) {
    clauses.push(retractMatch[1].trim())
  }
  const patterns = [
    /\b(?:don't|do not|never|avoid|skip|stop|forget|ignore|disregard|excluding)\s+([^,;.!?\n]+?)(?=[,;.!?\n]|\b(?:just|but|instead)\b|$)/gi,
    /\b(?:instead of|rather than|other than|except(?: for)?|not)\s+([^,;.!?\n]+?)(?=[,;.!?\n]|\b(?:just|but|instead)\b|$)/gi
  ]
  for (const re of patterns) {
    for (const m of query.matchAll(re)) {
      if (m[1].trim()) clauses.push(m[1].trim())
    }
  }
  return clauses
}

function applyAvailabilityGuard(result, options, disabled) {
  const idx = result.index
  if (idx === null || idx === undefined) return result
  if (!Number.isInteger(idx) || idx < 0 || idx >= options.length) {
    throw RangeError('Invalid choice')
  }
  if (disabled.includes(idx)) {
    const candidates = toCandidates(result.ranked || [])
    const question = `"${options[idx]}" unavailable.`
    return {
      ...result,
      status: 'unavailable',
      route: 'act',
      value: null,
      index: null,
      blocked: idx,
      reason: 'Best match unavailable',
      issues: [{ code: 'OPTION_UNAVAILABLE', reason: 'Best match unavailable', candidates, question }],
      candidates,
      question
    }
  }
  return result
}

async function runGuardMode(query, labels, disabled, scoreFn, cfg = {}) {
  let scores
  try {
    scores = await scoreFn(query.trim(), labels.map(normalizeLabel))
  } catch (err) {
    if (err instanceof RangeError) {
      return skipResult('UNSUPPORTED_TOKEN', err.message, { question: 'Rephrase.' })
    }
    throw err
  }

  if (!Array.isArray(scores) || scores.length !== labels.length || !scores.every(Number.isFinite)) {
    return skipResult('INVALID_SCORE', 'Non-finite score', { question: null })
  }

  const ranked = labels
    .map((value, index) => ({ index, value, score: Number(scores[index].toFixed(4)) }))
    .sort((a, b) => b.score - a.score)
  const [top, second] = ranked
  const candidates = toCandidates(ranked)
  const { probs, pNone } = softmaxWithNone(scores.map(s => 14 * s), 14 * 0.62)
  const { margin, entropy } = computeEntropyStats(probs)
  const escalateBelow = typeof cfg.escalateBelow === 'number' ? cfg.escalateBelow : 0

  const reject = (code, reason, question) => ({
    status: 'unknown',
    route: 'clarify',
    value: null,
    index: null,
    blocked: null,
    reason,
    confidence: Number(Math.max(probs[top.index] ?? 0, pNone).toFixed(5)),
    pNone: Number(pNone.toFixed(5)),
    margin,
    entropy,
    issues: [{ code, reason, candidates, question }],
    candidates,
    question,
    ranked
  })

  if (/\b(no|not|never|neither|except|excluding|without|avoid|instead|rather than|anything but|either|or)\b|n['’]t\b/i.test(query)) {
    return reject('EXCLUSION_OR_ALTERNATIVE', 'Exclusion/alternative', 'Which option?')
  }
  if (top.score < 0.65) {
    return reject('WEAK_MATCH', 'Weak match', 'Which option?')
  }
  if (!second && top.score < 0.78) {
    return reject('NO_CONTRAST', 'No contrast', `Confirm "${top.value}"?`)
  }
  if (second && top.score - second.score < 0.03) {
    return reject('CLOSE_CHOICES', 'Close choices', `"${top.value}" or "${second.value}"?`)
  }

  const bestProb = probs[top.index] ?? top.score
  if (escalateBelow > 0 && bestProb < escalateBelow) {
    return {
      status: 'escalate',
      route: 'escalate',
      value: null,
      index: null,
      blocked: null,
      confidence: Number(bestProb.toFixed(5)),
      pNone: Number(pNone.toFixed(5)),
      margin,
      entropy,
      issues: [{ code: 'LOW_CONFIDENCE_ESCALATE', reason: 'Below escalateBelow' }],
      candidates,
      question: 'Escalate.',
      ranked
    }
  }

  return applyAvailabilityGuard(
    {
      status: 'resolved',
      route: 'act',
      value: top.value,
      index: top.index,
      blocked: null,
      confidence: Number(bestProb.toFixed(5)),
      pNone: Number(pNone.toFixed(5)),
      margin,
      entropy,
      issues: [],
      candidates,
      question: null,
      ranked
    },
    labels,
    disabled
  )
}

async function runContrastMode(rawQuery, items, disabled, scoreFn, cfg = {}) {
  const query = rawQuery.trim().replace(/’/g, "'")
  const enableGuards = cfg.enableGuards !== false
  const escalateBelow = typeof cfg.escalateBelow === 'number' ? cfg.escalateBelow : 0

  const contradiction = enableGuards ? detectSemanticContradiction(query) : null
  if (contradiction) {
    return skipResult('CONTRADICTION', contradiction, {
      guardTriggers: ['SELF_CONTRADICTION'],
      question: 'Clarify single option.'
    })
  }

  const negAnalysis = enableGuards
    ? analyzeNegationAndExclusions(query, items)
    : {
        isPureNegation: false,
        allBanned: false,
        bannedIdx: new Set(),
        focus: { hasCorrection: false, effectiveQuery: query }
      }
  if (negAnalysis.isPureNegation) {
    return skipResult('PURE_NEGATION', negAnalysis.reason || 'Pure negation', {
      guardTriggers: ['PURE_NEGATION'],
      question: 'State what to do instead.'
    })
  }

  const focus = splitCorrectionFocus(query)
  const isolated = isolatePositiveClause(query).trim()
  const positiveText = focus.hasCorrection && focus.effectiveQuery.length < isolated.length
    ? focus.effectiveQuery.trim()
    : isolated
  const wasClarified = positiveText !== query
  const normalizedLabels = items.map(normalizeLabel)
  const trimmedPos =
    positiveText.replace(/^(?:please|i would like to|i need|show me|could you|can you)\s+/i, '').trim() || positiveText

  const optionTerms = normalizedLabels.map(contentTerms)
  const queryTerms = contentTerms(trimmedPos)
  const allOptStems = new Set(optionTerms.flat().map(stemTerm))
  const queryStems = new Set(queryTerms.map(stemTerm))
  const queryRemainder = queryTerms.filter(w => !allOptStems.has(stemTerm(w))).join(' ') || trimmedPos
  const labelRemainders = optionTerms.map(
    (terms, idx) => terms.filter(w => !queryStems.has(stemTerm(w))).join(' ') || normalizedLabels[idx].toLowerCase()
  )

  let rawScores
  let residualScores
  try {
    rawScores = await scoreFn(positiveText, normalizedLabels)
    residualScores = await scoreFn(queryRemainder, labelRemainders)
  } catch (err) {
    if (err instanceof RangeError) {
      return skipResult('UNSUPPORTED_TOKEN', err.message, { question: 'Rephrase.' })
    }
    throw err
  }

  if (
    rawScores.length !== items.length ||
    residualScores.length !== items.length ||
    ![...rawScores, ...residualScores].every(Number.isFinite)
  ) {
    return skipResult('INVALID_SCORE', 'Invalid score', { question: null })
  }

  const bannedSet = new Set(negAnalysis.bannedIdx)
  for (const banClause of extractBannedClauses(query)) {
    const banStems = new Set(contentTerms(banClause).map(stemTerm))
    if (banStems.size > 0) {
      for (let i = 0; i < optionTerms.length; i++) {
        const optStems = optionTerms[i].map(stemTerm)
        if (!optStems.length) continue
        const overlap = optStems.filter(st => banStems.has(st)).length
        if (overlap === optStems.length || (overlap >= 2 && overlap / optStems.length >= 0.5)) {
          bannedSet.add(i)
        }
      }
    }
    try {
      const banScores = await scoreFn(banClause, normalizedLabels)
      const maxBan = Math.max(...banScores)
      const secondBan = [...banScores].sort((a, b) => b - a)[1] ?? 0
      if (maxBan >= 0.72 && maxBan - secondBan >= 0.03) {
        bannedSet.add(banScores.indexOf(maxBan))
      }
    } catch {
      // ignore non-critical ban clause scoring failure
    }
  }

  const { eliminated } =
    enableGuards && items.length >= 2
      ? computeEliminatedMask(query, items, { ...negAnalysis, bannedIdx: new Set() })
      : { eliminated: new Set() }

  const guardTriggers = []
  if (focus.hasCorrection || wasClarified) guardTriggers.push('RETRACTION_FOCUS')
  if (bannedSet.size > 0) guardTriggers.push('BANNED_PRUNE')
  if (eliminated.size > 0) guardTriggers.push('NUMERIC_PRUNE')

  if (eliminated.size >= items.length) {
    return skipResult('IMPOSSIBLE_CONSTRAINT', 'No option satisfies constraints', {
      guardTriggers: [...guardTriggers, 'IMPOSSIBLE_CONSTRAINT'],
      question: 'None satisfy constraints.'
    })
  }

  const argMax = vec => vec.indexOf(Math.max(...vec))
  const literalTop = argMax(rawScores)
  const residualTop = argMax(residualScores)
  const hasNegMarker = /\b(?:no|not|never|without|except|excluding|avoid|but|neither|either|or|rather than|instead of)\b|n't\b/i.test(
    positiveText
  )
  const hasMultiMarker = /\b(?:both|either)\b.+\b(?:and|or)\b/i.test(positiveText)
  const isShortLabel = contentTerms(normalizedLabels[literalTop]).length <= 2
  const hasStemCollision = optionTerms.some(
    (terms, idx) =>
      idx !== literalTop &&
      terms.some(w => optionTerms[literalTop].some(z => stemTerm(w) === stemTerm(z)) && queryStems.has(stemTerm(w)))
  )
  const clearLead = rawScores[literalTop] > 0.89 && rawScores[literalTop] - rawScores[residualTop] > 0.1
  const residualWeight = clearLead || (isShortLabel && !hasStemCollision && !hasNegMarker && !hasMultiMarker) ? 0.2 : 0.8

  const combined = items.map((_, i) =>
    eliminated.has(i) ? -1 : Number((rawScores[i] * (1 - residualWeight) + (residualScores[i] + 0.04) * residualWeight).toFixed(4))
  )

  const ranked = items
    .map((value, index) => ({
      value,
      index,
      score: combined[index],
      original: rawScores[index],
      residual: residualScores[index]
    }))
    .sort((a, b) => b.score - a.score)

  const [best, second] = ranked
  const scoreMargin = best.score - (second?.score ?? 0.76)
  const needsReview = hasNegMarker || hasMultiMarker || (!wasClarified && /\b(?:and|then)\b/i.test(query))
  const candidates = toCandidates(ranked)

  const { probs, pNone } = softmaxWithNone(
    combined.map(s => (s <= -0.99 ? -60 : 14 * s)),
    14 * 0.60
  )
  const stats = computeEntropyStats(probs)
  const bestProb = probs[best.index] ?? Math.max(0, Math.min(best.score - 0.58, scoreMargin) - Number(needsReview) * 0.12)

  const meta = {
    confidence: Number(bestProb.toFixed(5)),
    pNone: Number(pNone.toFixed(5)),
    margin: stats.margin,
    entropy: stats.entropy,
    guardTriggers,
    evidence: {
      positive: positiveText,
      remainder: queryRemainder,
      labels: labelRemainders,
      weight: residualWeight,
      conflict: literalTop !== residualTop,
      banned: [...bannedSet]
    }
  }

  if (bannedSet.has(best.index)) {
    const alts = candidates.filter(cand => !bannedSet.has(cand.index))
    const question = alts.length ? `Avoid "${best.value}". Mean "${alts[0].value}"?` : 'Clarify non-excluded.'
    return {
      status: 'unknown',
      route: 'clarify',
      value: null,
      index: null,
      blocked: null,
      reason: 'Banned match',
      top: best.index,
      ranked,
      ...meta,
      issues: [{ code: 'BANNED_MATCH', reason: 'Banned match', candidates: alts, question }],
      candidates: alts,
      question
    }
  }

  const uncertainReason = needsReview
    ? 'Review exclusion/alternative'
    : best.score < 0.62
      ? 'Weak match'
      : scoreMargin < 0.04
        ? 'Top two close'
        : null

  if (escalateBelow > 0 && ((uncertainReason && best.score >= 0.62) || !uncertainReason) && bestProb < escalateBelow) {
    return {
      status: 'escalate',
      route: 'escalate',
      value: null,
      index: null,
      blocked: null,
      reason: 'Below escalateBelow',
      top: best.index,
      ranked,
      ...meta,
      guardTriggers: [...guardTriggers, 'ESCALATE_LOW_CONF'],
      issues: [{ code: 'LOW_CONFIDENCE_ESCALATE', reason: 'Below escalateBelow' }],
      candidates,
      question: 'Escalate.'
    }
  }

  if (uncertainReason) {
    return {
      status: 'unknown',
      route: 'clarify',
      value: null,
      index: null,
      blocked: null,
      reason: uncertainReason,
      top: best.index,
      ranked,
      ...meta,
      issues: [{ code: 'SEMANTIC_UNCERTAIN', reason: uncertainReason, candidates, question: 'Which option?' }],
      candidates,
      question: 'Which option?'
    }
  }

  return applyAvailabilityGuard(
    {
      status: 'resolved',
      route: 'act',
      value: best.value,
      index: best.index,
      blocked: null,
      top: best.index,
      ranked,
      ...meta,
      issues: [],
      candidates,
      question: null
    },
    items,
    disabled
  )
}

async function getScorer(cfg) {
  if (typeof cfg.embedder === 'function') return { scorer: cfg.embedder }
  if (typeof cfg.score === 'function') return { scorer: cfg.score }
  const loaded = await loadIntentBackend(cfg)
  if (loaded.kind === 'backend') {
    return {
      scorer: (query, labels) => scoreViaBackend(loaded.backend, query, labels),
      backend: loaded.backend
    }
  }
  return {
    scorer: (query, labels) => {
      const queryVec = loaded.engine.embed(query, { pooling: 'mean' })
      return labels.map(label => calibrateCosine(dotProduct(queryVec, getCachedEmbedding(loaded.engine, label))))
    },
    engine: loaded.engine
  }
}

// A literal label is unambiguous even when embedding scores tie. Apply the
// same disabled set and escalation policy on all paths, including memory.
function selected(index, labels, cfg, ranked, confidence, margin) {
  const value = labels[index]
  const candidates = toCandidates(ranked)
  const meta = { confidence, margin, ranked, candidates }
  const result = applyAvailabilityGuard({
    status: 'resolved', route: 'act', index, value, blocked: null, issues: [], question: null, ...meta
  }, labels, cfg.disabled)
  if (result.status === 'resolved' && confidence < cfg.escalateBelow)
    return skipResult('LOW_CONFIDENCE_ESCALATE', 'Below escalateBelow', {
      ...meta, status: 'escalate', route: 'escalate'
    })
  return result
}

function exact(text, labels, cfg) {
  const index = labels.findIndex(s => s.trim().toLowerCase() === text.trim().toLowerCase())
  if (index < 0) return null
  const ranked = labels.map((value,i) => ({value, index:i, score:Number(i === index)})).sort((a,b) => b.score-a.score)
  return selected(index, labels, cfg, ranked, 0.999, 1)
}

function checkMatch(text, result, cfg, head) {
  if (cfg.enableGuards !== false && result.status === 'resolved' && intentConflict(text, result.value, head?.questions[result.index]))
    return skipResult('COMMAND_CONFLICT', 'Check the requested action and its constraints.')
  return result
}

function matchHead(head, engine, text, labels, cfg) {
  const query = splitCorrectionFocus(text).effectiveQuery.replace(/\boff mute\b/gi, 'unmute')
  const vec = engine.embed(query, { pooling: 'mean' })
  const scores = head.weights.map(w => dotProduct(w, vec))
  const ranked = head.order.map((index,i) => ({index, value:labels[index], score:scores[i]})).sort((a,b) => b.score-a.score)
  const [first, second] = ranked
  const reject = Math.max(-1, ...scores.slice(labels.length))
  if (reject >= first.score) return skipResult('NO_COMMAND', 'No matching command')
  const margin = first.score - Math.max(reject, second?.score ?? 0)
  const confidence = Math.min(0.99, Math.max(0, first.score + 0.6 * margin))
  if (margin < 0.01 || confidence < head.cut)
    return skipResult('WEAK_MATCH', 'Confirm the command', { ranked, candidates:toCandidates(ranked), confidence, margin })
  return selected(first.index, labels, cfg, ranked, confidence, margin)
}

async function runIntentChoice(text, options, callCfg = {}) {
  const cfg = { ...callCfg }
  const normalized = normalizeOptions(options, cfg.disabled ?? [])
  const mode = cfg.mode ?? 'contrast'
  if (!['guard', 'contrast', 'cross'].includes(mode)) {
    throw TypeError(`Unsupported mode "${mode}"`)
  }

  const argIssue = validateChoiceArgs(text, normalized.labels, normalized.disabled, 32)
  if (argIssue) return argIssue
  const literal = exact(text, normalized.labels, { ...cfg, disabled: normalized.disabled })
  if (literal) return normalized.hasObjects && literal.index !== null ? { ...literal, id: normalized.items[literal.index].id } : literal

  if (cfg.enableGuards !== false) {
    const contra = detectSemanticContradiction(text)
    if (contra) {
      return skipResult('CONTRADICTION', contra, {
        guardTriggers: ['SELF_CONTRADICTION'],
        question: 'Clarify single action.'
      })
    }
  }

  const attachId = result => {
    const checked = checkMatch(text, result, cfg)
    return normalized.hasObjects && checked.index !== null ? { ...checked, id: normalized.items[checked.index].id } : checked
  }
  const classify = async backend => {
    const raw = await backend.intent(text, normalized.labels)
    const ranked = Array.isArray(raw.ranked) ? raw.ranked : []
    const candidates = toCandidates(ranked)
    if ((raw.status === 'suggestion' || raw.status === 'resolved') && normalized.labels[raw.index] && Number.isInteger(raw.index))
      return attachId(applyAvailabilityGuard({
        status: 'resolved', route: 'act', value: normalized.labels[raw.index], index: raw.index,
        blocked: null, issues: [], candidates, question: null, ranked
      }, normalized.labels, normalized.disabled))
    return skipResult('SEMANTIC_UNCERTAIN', raw.reason || 'No match', { candidates, ranked })
  }

  if (mode === 'cross') {
    if (cfg.backend) return classify(cfg.backend)
    if (normalized.labels.length > 16) {
      throw RangeError('Cross mode <= 16 options')
    }
    const loaded = await loadIntentBackend(cfg)
    if (loaded.kind !== 'engine') throw TypeError('Cross mode requires neural engine')
    return attachId(
      applyNeuroSymbolicGuards({
        query: text,
        options: normalized.labels,
        rawRunFn: (q, opts, c) => loaded.engine.rawRun(q, opts, c),
        cfg: { ...cfg, disabled: normalized.disabled }
      })
    )
  }

  if (mode === 'contrast') {
    const { scorer } = await getScorer(cfg)
    return attachId(await runContrastMode(text, normalized.labels, normalized.disabled, scorer, cfg))
  }

  const { scorer, backend } = await getScorer(cfg)
  if (backend) return classify(backend)
  return attachId(await runGuardMode(text, normalized.labels, normalized.disabled, scorer, cfg))
}

export function intent(text, options, config = {}) {
  if (config && (config.cartridge || config.memory)) {
    return intent.create(options, config).then(async palette => {
      try {
        return await palette.run(text, config)
      } finally {
        palette.dispose()
      }
    })
  }
  return runIntentChoice(text, options, config)
}

intent.create = async function createIntentPalette(commands, config = {}) {
  const normalized = normalizeOptions(commands, config.disabled ?? [])
  if (normalized.labels.length < 1 || normalized.labels.length > 32) {
    throw TypeError('intent.create requires 1..32 commands')
  }
  if (validateChoiceArgs('probe', normalized.labels, normalized.disabled, 32)?.issues?.[0]?.code === 'DUPLICATE_CHOICES') {
    throw TypeError('intent.create requires distinct labels')
  }

  const loaded = await loadIntentBackend(config)
  if (loaded.kind !== 'engine') throw TypeError('intent.create requires neural engine')
  const engine = loaded.engine
  const cartridgeMod = await import('./cartridge.mjs')

  let head, cartridgeRunner = null
  if (config.cartridge) {
    const cartBytes = await resolveBinaryResource(config.cartridge, { tier: 'intent', signal: config.signal, onProgress: config.onProgress })
    if (isIntentHead(cartBytes)) {
      if (config.modelBytes || config.modelUrl || config.assetUrl) throw Error('Use the built-in Intent model with trained commands.')
      head = readIntentHead(cartBytes, MANIFEST.models.intent.sha256, normalized.items)
    } else {
      const cartInfo = inspectPltc(cartBytes)
      if (cartInfo.version !== 1) {
        throw new Error(`intent.create() requires a v1 .func cartridge (got v${cartInfo.version})`)
      }
      cartridgeRunner = await cartridgeMod.createCartridgeRunner({
        engine,
        cartridgeBytes: cartBytes,
        spec: { id: 'intent', options: normalized.items, disabledIndices: normalized.disabled },
        guardConfig: config
      })
    }
  }

  const dim = 64
  const seed = 112
  const inputDim = engine.hiddenDim || 384
  const mem = await cartridgeMod.createWasmLearnMemory({ dim, mode: 'eq822' })
  const projector = buildOrthonormalMatrix(dim, inputDim, seed)
  const targetBank = buildOrthonormalMatrix(normalized.items.length + 1, dim, seed + 1009)
  const compatHash = computeFmemCompatHash({ kind: 'intent', inputDim, dim, projectorSeed: seed })
  const labelKeys = normalized.items.map(item => (item.hasId ? item.id : item.label))
  const activationThreshold = typeof config.activationThreshold === 'number' ? config.activationThreshold : 0.55

  let stepCount = 0
  let disposed = false
  const ensureAlive = () => {
    if (disposed) throw new Error('Intent palette disposed')
  }

  const resolveTargetIndex = target => {
    if (typeof target === 'number') {
      if (!Number.isInteger(target) || target < 0 || target >= normalized.items.length) {
        throw RangeError('Command out of range')
      }
      return target
    }
    const str = String(target)
    let idx = normalized.items.findIndex(item => item.id === str || item.label === str)
    if (idx < 0) {
      const lowered = str.trim().toLowerCase()
      idx = normalized.items.findIndex(
        item => item.label.toLowerCase() === lowered || item.id.toLowerCase() === lowered
      )
    }
    if (idx < 0) throw RangeError(`Unknown "${target}"`)
    return idx
  }

  async function loadMemory(bytesOrUrl) {
    const rawBytes = await resolveBinaryResource(bytesOrUrl, { signal: config.signal })
    const parsed = parseFmem(rawBytes, {
      expectedDim: dim,
      expectedKind: 'intent',
      expectedCompatHash: compatHash
    })
    mem.restore(
      remapFmemMatrix({
        parsed,
        curLabels: labelKeys,
        findNewIdx: savedLabel => normalized.items.findIndex(x => x.id === savedLabel || x.label === savedLabel),
        targetBank,
        dim,
        seed
      })
    )
    stepCount = parsed.header.stepCount
    return parsed.header
  }

  if (config.memory) {
    await loadMemory(config.memory)
  }

  async function match(text, mergedCfg) {
    if (mergedCfg.enableGuards !== false) {
      const contra = detectSemanticContradiction(text)
      if (contra) return skipResult('CONTRADICTION', contra, { question: 'Clarify single action.' })
      const negAnalysis = analyzeNegationAndExclusions(text, normalized.labels)
      if (negAnalysis.isPureNegation) {
        return skipResult('PURE_NEGATION', negAnalysis.reason || 'Pure negation', {
          question: 'State what to do instead.'
        })
      }
    }

    if (head?.negatives.has(rejectionKey(text))) return skipResult('NO_COMMAND', 'No matching command')
    if (stepCount > 0) {
      const recalledVec = mem.query(projectFmemVector(engine.embed(text, { pooling: 'mean' }), projector, inputDim, dim))
      let normSq = 0
      for (let i = 0; i < dim; i++) normSq += recalledVec[i] * recalledVec[i]
      if (Math.sqrt(normSq) >= activationThreshold) {
        let bestIdx = -1
        let bestDot = -Infinity
        let secondDot = -Infinity
        const entries = []
        for (let s = 0; s < normalized.items.length; s++) {
          let dot = 0
          const offset = s * dim
          for (let i = 0; i < dim; i++) {
            dot += recalledVec[i] * targetBank[offset + i]
          }
          entries.push({
            index: s,
            value: normalized.labels[s],
            label: normalized.labels[s],
            score: Number(Math.max(0, dot).toFixed(5))
          })
          if (dot > bestDot) {
            secondDot = bestDot
            bestDot = dot
            bestIdx = s
          } else if (dot > secondDot) {
            secondDot = dot
          }
        }

        if (bestIdx >= 0 && bestDot >= activationThreshold && bestDot - secondDot >= 0.15) {
          const ranked = entries.sort((a, b) => b.score - a.score)
          const confidence = Number(Math.min(0.99, Math.max(0.75, bestDot)).toFixed(5))
          const result = selected(bestIdx, normalized.labels, mergedCfg, ranked, confidence,
            entries.length > 1 ? bestDot - secondDot : bestDot)
          return result.status === 'resolved' ? { ...result, learned: true } : result
        }
      }
    }

    if (head) return matchHead(head, engine, text, normalized.labels, mergedCfg)
    return cartridgeRunner
      ? cartridgeRunner.choice(text, normalized.labels, mergedCfg)
      : runIntentChoice(text, normalized.labels, mergedCfg)
  }

  return {
    commands: normalized.items.map(item => ({ ...item })),

    async run(text, callOpts = {}) {
      ensureAlive()
      const extraDisabled = Array.isArray(callOpts.disabled) ? callOpts.disabled : []
      const disabledUnion = [...new Set([...normalized.disabled, ...extraDisabled])].sort((a, b) => a - b)
      const mergedCfg = { ...config, ...callOpts, disabled: disabledUnion }
      const argIssue = validateChoiceArgs(text, normalized.labels, mergedCfg.disabled, 32)
      if (argIssue) return argIssue

      const literal = exact(text, normalized.labels, mergedCfg)
      const res = literal ?? checkMatch(text, await match(text, mergedCfg), mergedCfg, head)
      return normalized.hasObjects && res.index !== null ? { ...res, id: normalized.items[res.index].id } : res
    },

    async learn(text, target, strength = 1.0) {
      ensureAlive()
      if (head?.negatives.has(rejectionKey(text))) throw Error('Remove this rejection from training first.')
      const idx = resolveTargetIndex(target)
      const keyVec = projectFmemVector(engine.embed(text, { pooling: 'mean' }), projector, inputDim, dim)
      const valVec = targetBank.subarray(idx * dim, (idx + 1) * dim)
      mem.learn(keyVec, valVec, strength)
      stepCount++
    },

    exportMemory({ dtype = 'f32' } = {}) {
      ensureAlive()
      return encodeFmem({
        dim,
        dtype,
        inputDim,
        stepCount,
        eq822: true,
        kind: 'intent',
        compatHash,
        labels: labelKeys,
        projectorSeed: seed,
        matrix: mem.snapshot()
      })
    },

    loadMemory: async bytesOrUrl => {
      ensureAlive()
      return loadMemory(bytesOrUrl)
    },

    resetMemory() {
      ensureAlive()
      mem.reset()
      stepCount = 0
    },

    dispose() {
      if (!disposed) {
        disposed = true
        mem.dispose?.()
      }
    }
  }
}
