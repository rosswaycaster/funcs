// Browser-safe `.func` v1 cartridge runtime & bounded fast-weight learn memory.
// Zero top-level node:* imports (compatible with browsers and Node >= 24).

import { createFnc2Engine } from './fnc2.mjs'
import {
  analyzeNegationAndExclusions,
  applyNeuroSymbolicGuards,
  projectFmemVector
} from './guard.mjs'
import { parsePltcV1 } from './pltc-v2.mjs'
import {
  buildOrthonormalMatrix,
  computeFrobeniusNorm,
  computeSpectralNorm,
  crc32,
  decodeBase64,
  encodeBase64,
  l2NormalizeInPlace,
  loadAssetBytes,
  softmaxInPlace
} from './utils.mjs'

export const PLTC_MAGIC = 'PLTC'
export const PLTC_MAX_BYTES = 204_800
export const DTYPE_F32 = 0
export const DTYPE_INT8_ROW_F32 = 1
export const DTYPE_INT4_G64_F16 = 2

export const FLAG_HAS_PROTOTYPES = 1
export const FLAG_HAS_NOUL = 2
export const FLAG_HAS_SCORE = 4
export const FLAG_BACKBONE_BGE = 8
export const FLAG_HOUSEHOLDER_INT8 = 16
export const FLAG_PROCRUSTES_ONLY = 32

export { crc32, computeFrobeniusNorm, computeSpectralNorm }

const DEFAULT_LEARN_WASM_URL = import.meta.funcsNative ? null : new URL('../assets/plato112_learn.wasm', import.meta.url).href
const EPS = 1e-8
const VALID_LEARN_MODES = new Set(['eq822', 'hebbian', 'deltanet'])

function geluTanh(x) {
  return 0.5 * x * (1 + Math.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)))
}

// Use one native call per dense layer, preserving JS Number precision until
// the projected features are stored or passed through the activation.
function affine(weights, input, bias) {
  if (import.meta.funcsNative) return globalThis.nativeAffine(weights, input, bias ?? new Float32Array())
  const output = new Float64Array(weights.length / input.length)
  for (let i = 0; i < output.length; i++) {
    let acc = bias?.[i] ?? 0
    const offset = i * input.length
    for (let j = 0; j < input.length; j++) acc += weights[offset + j] * input[j]
    output[i] = acc
  }
  return output
}

function softmaxArray(logits) {
  return softmaxInPlace(new Float32Array(logits))
}

export function parsePltcCartridge(bytes) {
  const { header, tensorMeta, tensors } = parsePltcV1(bytes)
  return { header, tensorMeta, tensors }
}

export function computeHouseholderOrthogonalityError(cartridge) {
  const { dimR, numHouseholder } = cartridge.header
  const householderVecs = cartridge.tensors.U_householder
  if (!householderVecs || !numHouseholder) return 0

  const Q = new Float64Array(dimR * dimR)
  for (let i = 0; i < dimR; i++) {
    Q[i * dimR + i] = 1
  }

  for (let j = 0; j < numHouseholder; j++) {
    const u = householderVecs.subarray(j * dimR, (j + 1) * dimR)
    for (let col = 0; col < dimR; col++) {
      let dot = 0
      for (let row = 0; row < dimR; row++) {
        dot += u[row] * Q[row * dimR + col]
      }
      for (let row = 0; row < dimR; row++) {
        Q[row * dimR + col] -= 2 * dot * u[row]
      }
    }
  }

  let frobSq = 0
  for (let i = 0; i < dimR; i++) {
    for (let j = 0; j < dimR; j++) {
      let dot = 0
      for (let k = 0; k < dimR; k++) {
        dot += Q[k * dimR + i] * Q[k * dimR + j]
      }
      const diff = dot - (i === j ? 1 : 0)
      frobSq += diff * diff
    }
  }
  return Math.sqrt(frobSq)
}

function formatSpecOptionText(option) {
  if (typeof option === 'string') return option
  const label = String(option.label ?? option.name ?? option.id ?? '')
  const description = String(option.description || '').trim()
  return description ? `${label}: ${description}` : label
}

export async function createCartridgeRunner({
  engine = null,
  wasmBytes,
  wasmUrl,
  modelBytes,
  modelUrl,
  tokenizerJson,
  vocabText,
  vocabUrl,
  cartridgeBytes = null,
  cartridgeUrl = null,
  pooling = 'mean',
  spec = null,
  guardConfig = {}
} = {}) {
  if (pooling !== 'mean' && pooling !== 'cls') {
    throw new TypeError(`Unsupported pooling: ${pooling}`)
  }

  const eng =
    engine ||
    (await createFnc2Engine({
      wasmBytes,
      wasmUrl,
      modelBytes,
      modelUrl,
      tokenizerJson,
      vocabText,
      vocabUrl
    }))

  let cartridge = null
  if (cartridgeBytes || cartridgeUrl) {
    const rawCart = cartridgeBytes
      ? cartridgeBytes instanceof Uint8Array
        ? cartridgeBytes
        : new Uint8Array(cartridgeBytes)
      : await loadAssetBytes(cartridgeUrl)
    cartridge = parsePltcCartridge(rawCart)
  }

  const defaultDisabled = new Set(spec?.disabledIndices || [])
  const mergedGuardDefaults = {
    enableGuards: true,
    reverseAvg: false,
    clarifyMargin: 0.06,
    clarifyEntropy: 0.85,
    minTieSecondProb: 0.22,
    escalateBelow: 0,
    ...guardConfig
  }

  const optionXCache = new Map()
  const optionZCache = new Map()
  const embedText = text => eng.embed(text, { pooling })

  function encodeZFromStudent(x) {
    if (!cartridge) return x
    const { dimR, numHouseholder, flags } = cartridge.header
    const Wp = cartridge.tensors.W_procrustes
    const bp = cartridge.tensors.b_proj
    const z = new Float32Array(affine(Wp, x, bp))

    if (!(flags & FLAG_PROCRUSTES_ONLY) && numHouseholder > 0) {
      const U = cartridge.tensors.U_householder
      for (let k = 0; k < numHouseholder; k++) {
        const uOffset = k * dimR
        let dot = 0
        for (let i = 0; i < dimR; i++) {
          dot += U[uOffset + i] * z[i]
        }
        for (let i = 0; i < dimR; i++) {
          z[i] -= 2 * dot * U[uOffset + i]
        }
      }
    }
    return l2NormalizeInPlace(z)
  }

  function getOptionEmbeddings(optionTexts) {
    const xs = new Array(optionTexts.length)
    const zs = new Array(optionTexts.length)
    for (let i = 0; i < optionTexts.length; i++) {
      const key = optionTexts[i]
      let x = optionXCache.get(key)
      if (!x) {
        x = embedText(key)
        optionXCache.set(key, x)
      }
      let z = optionZCache.get(key)
      if (!z) {
        z = encodeZFromStudent(x)
        optionZCache.set(key, z)
      }
      xs[i] = x
      zs[i] = z
    }
    return { xs, zs }
  }

  const specLabelToText = new Map()
  if (spec?.options) {
    getOptionEmbeddings(
      spec.options.map(opt => {
        const formatted = formatSpecOptionText(opt)
        specLabelToText.set(typeof opt === 'string' ? opt : opt.label, formatted)
        return formatted
      })
    )
  }

  const resolveOptionTexts = options =>
    options.map(opt => (typeof opt === 'string' ? specLabelToText.get(opt) ?? opt : formatSpecOptionText(opt)))

  function scoreChoiceSync(zQ, xQ, zOpts, xOpts, isSpecMenu, cfg = {}) {
    const numOpts = zOpts.length
    if (!cartridge) {
      const scale = typeof cfg.baseAlpha === 'number' ? cfg.baseAlpha : 10
      const noneBias = typeof cfg.baseNoneBias === 'number' ? cfg.baseNoneBias : 2.5
      const logitsAll = new Float32Array(numOpts + 1)
      for (let m = 0; m < numOpts; m++) {
        let dot = 0
        const xOpt = xOpts[m]
        for (let i = 0; i < xQ.length; i++) {
          dot += xQ[i] * xOpt[i]
        }
        logitsAll[m] = scale * dot
      }
      logitsAll[numOpts] = noneBias
      const allProbs = softmaxArray(logitsAll)
      return {
        probs: Array.from(allProbs.subarray(0, numOpts)),
        pNone: allProbs[numOpts],
        fpLast: 0,
        fpHistory: [],
        loopsRun: 0,
        nli: Array.from({ length: numOpts }, () => ({ entail: 0, neutral: 1, contradict: 0 }))
      }
    }

    const hdr = cartridge.header
    const tensors = cartridge.tensors
    const dimR = hdr.dimR
    const calTemp = Math.max(hdr.calT, 1e-4)
    const calNoneBias = hdr.calNoneBias
    const alpha = tensors.alpha[0]

    if (hdr.flags & FLAG_PROCRUSTES_ONLY) {
      const logitsAll = new Float32Array(numOpts + 1)
      for (let m = 0; m < numOpts; m++) {
        let dot = 0
        const zOpt = zOpts[m]
        for (let i = 0; i < dimR; i++) {
          dot += zQ[i] * zOpt[i]
        }
        logitsAll[m] = (alpha * dot) / calTemp
      }
      logitsAll[numOpts] = calNoneBias / calTemp
      const allProbs = softmaxArray(logitsAll)
      return {
        probs: Array.from(allProbs.subarray(0, numOpts)),
        pNone: allProbs[numOpts],
        fpLast: 0,
        fpHistory: [],
        loopsRun: 0,
        nli: Array.from({ length: numOpts }, () => ({ entail: 0, neutral: 1, contradict: 0 }))
      }
    }

    const rankB = hdr.rB
    const headOptHidden = hdr.headHidden
    const headNoneHidden = hdr.hNone
    const hasProtos = Boolean((hdr.flags & FLAG_HAS_PROTOTYPES) && isSpecMenu && numOpts === hdr.numOpts)

    const qProj = new Float32Array(affine(tensors.A_b, zQ))

    const optLogits = new Float32Array(numOpts)
    const pairFeatures = new Float32Array(4 * dimR)

    for (let m = 0; m < numOpts; m++) {
      const zOpt = zOpts[m]
      let cos = 0
      let bilinear = 0
      for (let i = 0; i < dimR; i++) {
        cos += zQ[i] * zOpt[i]
        pairFeatures[i] = zQ[i]
        pairFeatures[dimR + i] = zOpt[i]
        pairFeatures[2 * dimR + i] = zQ[i] * zOpt[i]
        pairFeatures[3 * dimR + i] = zQ[i] - zOpt[i]
      }
      const optBil = affine(tensors.B_b, zOpt)
      for (let k = 0; k < rankB; k++) bilinear += optBil[k] * qProj[k]

      let mlp = tensors.opt_b2[0]
      const hidden = affine(tensors.opt_w1, pairFeatures, tensors.opt_b1)
      for (let h = 0; h < headOptHidden; h++) mlp += tensors.opt_w2[h] * geluTanh(hidden[h])

      let protoScore = 0
      if (hasProtos) {
        const protoOffset = m * dimR
        for (let i = 0; i < dimR; i++) {
          protoScore += tensors.P_task[protoOffset + i] * zQ[i]
        }
        protoScore += tensors.opt_bias[m]
      }

      optLogits[m] = alpha * cos + bilinear + mlp + protoScore
    }

    const zMean = new Float32Array(dimR)
    const zMax = new Float32Array(dimR).fill(-1e4)
    for (let m = 0; m < numOpts; m++) {
      const zOpt = zOpts[m]
      for (let i = 0; i < dimR; i++) {
        zMean[i] += zOpt[i]
        if (zOpt[i] > zMax[i]) zMax[i] = zOpt[i]
      }
    }
    for (let i = 0; i < dimR; i++) {
      zMean[i] /= Math.max(numOpts, 1)
    }

    let maxLogit = -Infinity
    let secondLogit = -Infinity
    for (let m = 0; m < numOpts; m++) {
      const val = optLogits[m]
      if (val > maxLogit) {
        secondLogit = maxLogit
        maxLogit = val
      } else if (val > secondLogit) {
        secondLogit = val
      }
    }

    const noneFeatures = new Float32Array(3 * dimR + 2)
    for (let i = 0; i < dimR; i++) {
      noneFeatures[i] = zQ[i]
      noneFeatures[dimR + i] = zMean[i]
      noneFeatures[2 * dimR + i] = zMax[i]
    }
    noneFeatures[3 * dimR] = maxLogit
    noneFeatures[3 * dimR + 1] = numOpts >= 2 ? maxLogit - secondLogit : 0

    let noneLogit = tensors.none_b2[0]
    const noneHidden = affine(tensors.none_w1, noneFeatures, tensors.none_b1)
    for (let h = 0; h < headNoneHidden; h++) noneLogit += tensors.none_w2[h] * geluTanh(noneHidden[h])

    const logitsAll = new Float32Array(numOpts + 1)
    for (let m = 0; m < numOpts; m++) {
      logitsAll[m] = optLogits[m] / calTemp
    }
    logitsAll[numOpts] = (noneLogit + calNoneBias) / calTemp

    const allProbs = softmaxArray(logitsAll)
    const probs = Array.from(allProbs.subarray(0, numOpts))
    return {
      probs,
      pNone: allProbs[numOpts],
      fpLast: 0,
      fpHistory: [],
      loopsRun: 0,
      nli: Array.from({ length: numOpts }, (_, i) => ({
        entail: probs[i],
        neutral: 1 - probs[i],
        contradict: 0
      }))
    }
  }

  function rawRun(query, options, cfg = {}) {
    const xQ = embedText(query)
    const { xs, zs } = getOptionEmbeddings(resolveOptionTexts(options))
    const isSpecMenu = Boolean(spec?.options && options.length === spec.options.length)
    return scoreChoiceSync(encodeZFromStudent(xQ), xQ, zs, xs, isSpecMenu, cfg)
  }

  function formatUnguardedChoice(raw, options, cfg = {}) {
    const labels = options.map(opt => (typeof opt === 'string' ? opt : opt.label))
    const disabledSet = new Set(Array.isArray(cfg.disabled) ? cfg.disabled : defaultDisabled)
    const { probs, pNone } = raw

    let bestIdx = -1
    let bestP = pNone
    for (let i = 0; i < probs.length; i++) {
      if (probs[i] > bestP) {
        bestP = probs[i]
        bestIdx = i
      }
    }

    const ranked = labels
      .map((label, index) => ({
        index,
        value: label,
        label,
        score: Number(probs[index].toFixed(5))
      }))
      .sort((a, b) => b.score - a.score)

    const margin = Number(((ranked[0]?.score ?? 0) - (ranked[1]?.score ?? 0)).toFixed(5))
    const escalateBelow = typeof cfg.escalateBelow === 'number' ? cfg.escalateBelow : 0
    const baseMeta = {
      confidence: Number(bestP.toFixed(5)),
      pNone: Number(pNone.toFixed(5)),
      margin,
      entropy: 0,
      probs,
      ranked,
      candidates: ranked.slice(0, 4)
    }

    if (bestIdx === -1) {
      return {
        status: 'unknown',
        route: 'clarify',
        index: null,
        value: null,
        blocked: null,
        ...baseMeta,
        confidence: Number(pNone.toFixed(5)),
        issues: [{ code: 'ABSTAINED_NONE', reason: 'NONE won' }],
        question: 'Clarify.'
      }
    }
    if (escalateBelow > 0 && bestP < escalateBelow) {
      return {
        status: 'escalate',
        route: 'escalate',
        index: null,
        value: null,
        blocked: null,
        ...baseMeta,
        issues: [{ code: 'LOW_CONFIDENCE_ESCALATE', reason: 'Below escalateBelow' }],
        question: 'Escalate.'
      }
    }
    if (disabledSet.has(bestIdx)) {
      return {
        status: 'unavailable',
        route: 'act',
        index: null,
        value: null,
        blocked: bestIdx,
        ...baseMeta,
        issues: [{ code: 'OPTION_UNAVAILABLE', reason: `"${labels[bestIdx]}" disabled` }],
        question: `"${labels[bestIdx]}" disabled.`
      }
    }
    return {
      status: 'resolved',
      route: 'act',
      index: bestIdx,
      value: labels[bestIdx],
      blocked: null,
      ...baseMeta,
      issues: [],
      question: null
    }
  }

  async function choice(query, options = null, cfg = {}) {
    const mergedCfg = { ...mergedGuardDefaults, ...cfg }
    const enableGuards = mergedCfg.enableGuards !== false
    const labels = (options || spec?.options || []).map(opt => (typeof opt === 'string' ? opt : opt.label))

    if (!enableGuards) {
      return formatUnguardedChoice(rawRun(query, labels, mergedCfg), labels, mergedCfg)
    }

    const negAnalysis = analyzeNegationAndExclusions(query, labels)
    const xQ = embedText(negAnalysis.focus?.hasCorrection ? negAnalysis.focus.effectiveQuery : query)
    const { xs, zs } = getOptionEmbeddings(resolveOptionTexts(labels))
    const zQ = encodeZFromStudent(xQ)
    const isSpecMenu = Boolean(spec?.options && labels.length === spec.options.length)

    return applyNeuroSymbolicGuards({
      query,
      options: labels,
      rawRunFn: (_q, opts, c) =>
        opts.length === labels.length && opts[0] === labels[0]
          ? scoreChoiceSync(zQ, xQ, zs, xs, isSpecMenu, c)
          : scoreChoiceSync(
              zQ,
              xQ,
              opts.map(lbl => zs[labels.indexOf(lbl)]),
              opts.map(lbl => xs[labels.indexOf(lbl)]),
              isSpecMenu,
              c
            ),
      cfg: mergedCfg
    })
  }

  return {
    choice,
    rawRun,
    embedText,
    encodeZFromStudent,
    cartridgeHeader: cartridge ? cartridge.header : null,
    orthogonalityError: () => (cartridge ? computeHouseholderOrthogonalityError(cartridge) : 0),
    engine: eng
  }
}

function validateLearnOptions({ dim, mode = 'eq822', eta = 1, beta = 1 } = {}) {
  if (!Number.isInteger(dim) || dim <= 0) {
    throw new RangeError(`Bad dim ${dim}`)
  }
  if (!VALID_LEARN_MODES.has(mode)) {
    throw new RangeError(`Bad mode ${mode}`)
  }
  if (!Number.isFinite(eta) || !Number.isFinite(beta)) {
    throw new RangeError('Non-finite')
  }
  return { dim, mode, eta, beta }
}

function copyVector(src, dst, dim, normalize = false) {
  if (!src || typeof src.length !== 'number' || src.length !== dim) {
    throw new RangeError(`Len != ${dim}`)
  }
  let normSq = 0
  for (let i = 0; i < dim; i++) {
    if (!Number.isFinite(src[i])) {
      throw new RangeError(`Non-finite at ${i}`)
    }
    normSq += src[i] * src[i]
    dst[i] = src[i]
  }
  if (normalize) {
    const norm = Math.sqrt(normSq)
    if (!Number.isFinite(norm) || norm <= EPS) {
      throw new RangeError(`Norm ${norm}`)
    }
    const inv = 1 / norm
    for (let i = 0; i < dim; i++) {
      dst[i] *= inv
    }
  }
}

function extractCandidateVector(candidate) {
  if (candidate && typeof candidate === 'object' && !ArrayBuffer.isView(candidate) && !Array.isArray(candidate)) {
    return candidate.vector ?? candidate.vec ?? candidate.embedding
  }
  return candidate
}

function buildRecallResult(vHat, candidates, dim) {
  let normSq = 0
  for (let i = 0; i < dim; i++) {
    normSq += vHat[i] * vHat[i]
  }
  const retrievalNorm = Math.sqrt(normSq)
  const denom = Math.max(retrievalNorm, EPS)
  const scores = new Float32Array(candidates.length)
  const entries = new Array(candidates.length)
  let bestIndex = -1
  let bestScore = -Infinity

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i]
    const vec = extractCandidateVector(item)
    if (!vec || typeof vec.length !== 'number' || vec.length !== dim) {
      throw new RangeError(`Candidate ${i} len != ${dim}`)
    }
    let dot = 0
    let candNormSq = 0
    for (let j = 0; j < dim; j++) {
      if (!Number.isFinite(vec[j])) {
        throw new RangeError(`Candidate ${i} non-finite`)
      }
      dot += vHat[j] * vec[j]
      candNormSq += vec[j] * vec[j]
    }
    const candNorm = Math.sqrt(candNormSq)
    if (!Number.isFinite(candNorm) || candNorm <= EPS) {
      throw new RangeError(`Candidate ${i} norm <= ${EPS}`)
    }
    const scoreVal = dot / (denom * candNorm)
    scores[i] = scoreVal
    const entry = { index: i, score: scoreVal }
    if (item && typeof item === 'object' && !ArrayBuffer.isView(item) && !Array.isArray(item)) {
      if (item.id !== undefined) entry.id = item.id
      if (item.label !== undefined) entry.label = item.label
    }
    entries[i] = entry
    if (scoreVal > bestScore) {
      bestScore = scoreVal
      bestIndex = i
    }
  }

  return {
    retrievalNorm,
    bestIndex,
    bestScore: bestIndex >= 0 ? bestScore : 0,
    bestCandidate: bestIndex >= 0 ? candidates[bestIndex] : null,
    scores,
    ranked: entries.slice().sort((a, b) => b.score - a.score)
  }
}

export function createLearnMemory(opts) {
  const { dim, mode, eta, beta } = validateLearnOptions(opts)
  const matrix = new Float32Array(dim * dim)
  const kUnit = new Float32Array(dim)
  const vUnit = new Float32Array(dim)
  const qUnit = new Float32Array(dim)
  const uVec = new Float32Array(dim)
  const wVec = new Float32Array(dim)
  const pVec = new Float32Array(dim)

  function query(q) {
    copyVector(q, qUnit, dim, true)
    const out = new Float32Array(dim)
    for (let i = 0; i < dim; i++) {
      const rowOffset = i * dim
      let dot = 0
      for (let j = 0; j < dim; j++) {
        dot += matrix[rowOffset + j] * qUnit[j]
      }
      out[i] = dot
    }
    return out
  }

  return {
    dim,
    mode,
    eta,
    beta,
    backend: 'js',
    learn(k, v, s = 1) {
      copyVector(k, kUnit, dim, true)
      copyVector(v, vUnit, dim, true)
      if (mode === 'eq822') {
        if (!Number.isFinite(s)) throw new RangeError('s non-finite')
        const sClamped = s < 0 ? 0 : s > 1 ? 1 : s
        wVec.fill(0)
        for (let i = 0; i < dim; i++) {
          const rowOffset = i * dim
          const vi = vUnit[i]
          let dot = 0
          for (let j = 0; j < dim; j++) {
            const aij = matrix[rowOffset + j]
            dot += aij * kUnit[j]
            wVec[j] += vi * aij
          }
          uVec[i] = dot
        }
        let c = 0
        for (let i = 0; i < dim; i++) {
          c += vUnit[i] * uVec[i]
        }
        for (let i = 0; i < dim; i++) {
          pVec[i] = (1 + c) * vUnit[i] - uVec[i]
        }
        for (let i = 0; i < dim; i++) {
          const sp = sClamped * pVec[i]
          const sv = sClamped * vUnit[i]
          const rowOffset = i * dim
          for (let j = 0; j < dim; j++) {
            matrix[rowOffset + j] += sp * kUnit[j] - sv * wVec[j]
          }
        }
      } else if (mode === 'hebbian') {
        for (let i = 0; i < dim; i++) {
          const ev = eta * vUnit[i]
          const rowOffset = i * dim
          for (let j = 0; j < dim; j++) {
            matrix[rowOffset + j] += ev * kUnit[j]
          }
        }
      } else {
        for (let i = 0; i < dim; i++) {
          const rowOffset = i * dim
          let dot = 0
          for (let j = 0; j < dim; j++) {
            dot += matrix[rowOffset + j] * kUnit[j]
          }
          pVec[i] = beta * (vUnit[i] - dot)
        }
        for (let i = 0; i < dim; i++) {
          const bp = pVec[i]
          const rowOffset = i * dim
          for (let j = 0; j < dim; j++) {
            matrix[rowOffset + j] += bp * kUnit[j]
          }
        }
      }
    },
    query,
    recall: (q, candidates) => buildRecallResult(query(q), candidates, dim),
    spectralNorm: () => computeSpectralNorm(matrix, dim),
    frobeniusNorm: () => computeFrobeniusNorm(matrix, dim),
    reset: () => matrix.fill(0),
    snapshot: () => new Float32Array(matrix),
    restore: nextMatrix => {
      if (!nextMatrix || nextMatrix.length !== dim * dim) {
        throw new RangeError(`Len != ${dim * dim}`)
      }
      matrix.set(nextMatrix)
    }
  }
}

export async function createWasmLearnMemory(opts) {
  if (import.meta.funcsNative) return createLearnMemory(opts)
  const { wasmBytes, wasmUrl, ...rest } = opts ?? {}
  const { dim, mode, eta, beta } = validateLearnOptions(rest)
  const mod = await WebAssembly.compile(await loadAssetBytes(wasmBytes || wasmUrl || DEFAULT_LEARN_WASM_URL))
  if (WebAssembly.Module.imports(mod).length > 0) {
    throw new Error('learn-kernel wasm expects 0 imports')
  }
  const ex = (await WebAssembly.instantiate(mod, {})).exports
  if (ex.learn_init(dim) !== 0) {
    throw new RangeError(`learn_init(${dim}) failed`)
  }

  const vecBytes = dim * 4
  const kPtr = ex.mem_alloc(vecBytes)
  const vPtr = ex.mem_alloc(vecBytes)
  const qPtr = ex.mem_alloc(vecBytes)
  const outPtr = ex.mem_alloc(vecBytes)
  const statePtr = ex.learn_state_ptr()
  if (!kPtr || !vPtr || !qPtr || !outPtr) {
    throw new Error('mem_alloc failed')
  }

  let cachedBuf = ex.memory.buffer
  let kView = new Float32Array(cachedBuf, kPtr, dim)
  let vView = new Float32Array(cachedBuf, vPtr, dim)
  let qView = new Float32Array(cachedBuf, qPtr, dim)
  let outView = new Float32Array(cachedBuf, outPtr, dim)
  let stateView = new Float32Array(cachedBuf, statePtr, dim * dim)

  function refreshViewsIfNeeded() {
    if (ex.memory.buffer !== cachedBuf) {
      cachedBuf = ex.memory.buffer
      kView = new Float32Array(cachedBuf, kPtr, dim)
      vView = new Float32Array(cachedBuf, vPtr, dim)
      qView = new Float32Array(cachedBuf, qPtr, dim)
      outView = new Float32Array(cachedBuf, outPtr, dim)
      stateView = new Float32Array(cachedBuf, statePtr, dim * dim)
    }
  }

  function query(q) {
    refreshViewsIfNeeded()
    copyVector(q, qView, dim)
    if (ex.learn_query(qPtr, outPtr) !== 0) {
      throw new RangeError('learn_query failed')
    }
    return new Float32Array(outView)
  }

  return {
    dim,
    mode,
    eta,
    beta,
    backend: 'wasm-simd128',
    learn(k, v, s = 1) {
      refreshViewsIfNeeded()
      copyVector(k, kView, dim)
      copyVector(v, vView, dim)
      let rc
      if (mode === 'eq822') {
        if (!Number.isFinite(s)) throw new RangeError('s non-finite')
        rc = ex.learn_step_eq822(kPtr, vPtr, s)
      } else if (mode === 'hebbian') {
        rc = ex.learn_step_hebbian(kPtr, vPtr, eta)
      } else {
        rc = ex.learn_step_deltanet(kPtr, vPtr, beta)
      }
      if (rc !== 0) throw new RangeError(`WASM learn: ${rc}`)
    },
    query,
    // These diagnostics are used only by the local research helpers.
    ...(!import.meta.funcsCompact && {
      recall: (q, candidates) => buildRecallResult(query(q), candidates, dim),
      spectralNorm: () => {
        refreshViewsIfNeeded()
        return computeSpectralNorm(stateView, dim)
      },
      frobeniusNorm: () => {
        refreshViewsIfNeeded()
        return computeFrobeniusNorm(stateView, dim)
      }
    }),
    reset: () => {
      if (ex.learn_reset() !== 0) throw new Error('learn_reset failed')
    },
    snapshot: () => {
      refreshViewsIfNeeded()
      return new Float32Array(stateView)
    },
    restore: nextMatrix => {
      if (!nextMatrix || nextMatrix.length !== dim * dim) {
        throw new RangeError(`Len != ${dim * dim}`)
      }
      refreshViewsIfNeeded()
      stateView.set(nextMatrix)
    },
    wasmMemoryBytes: () => ex.memory.buffer.byteLength,
    dispose: () => {
      ex.mem_free(kPtr, vecBytes)
      ex.mem_free(vPtr, vecBytes)
      ex.mem_free(qPtr, vecBytes)
      ex.mem_free(outPtr, vecBytes)
    },
    exports: ex
  }
}

function fnv1aHex(bytes, extra = '') {
  let hash = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]
    hash = Math.imul(hash, 0x01000193)
  }
  for (let i = 0; i < extra.length; i++) {
    hash ^= extra.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function createDeterministicProjector({ inputDim = 384, dim = 64, seed = 112 } = {}) {
  if (!Number.isInteger(inputDim) || inputDim <= 0 || !Number.isInteger(dim) || dim <= 0 || dim > inputDim) {
    throw new RangeError(`Invalid dim ${inputDim}->${dim}`)
  }
  const matrix = buildOrthonormalMatrix(dim, inputDim, seed)
  const hash = fnv1aHex(
    new Uint8Array(matrix.buffer, matrix.byteOffset, matrix.byteLength),
    `${inputDim}:${dim}:${seed}`
  )
  return { inputDim, dim, seed, matrix, hash }
}

export async function createPersistentLearnMemory({
  dim = 64,
  inputDim = 384,
  mode = 'eq822',
  eta = 1,
  beta = 1,
  storageKey = 'funcs:learn:v1',
  storage,
  wasmBytes,
  wasmUrl,
  useWasm = true,
  projector
} = {}) {
  const memStore = new Map()
  const hasLocalStorage = typeof globalThis.localStorage !== 'undefined' && Boolean(globalThis.localStorage)
  const store = storage || (hasLocalStorage
    ? globalThis.localStorage
    : {
        getItem: k => (memStore.has(k) ? memStore.get(k) : null),
        setItem: (k, v) => memStore.set(String(k), String(v)),
        removeItem: k => memStore.delete(String(k))
      })
  const storageKind = storage ? 'custom' : hasLocalStorage ? 'localStorage' : 'memory'

  let projObj
  if (projector?.matrix instanceof Float32Array) {
    projObj = {
      inputDim: projector.inputDim || Math.floor(projector.matrix.length / dim),
      dim,
      matrix: projector.matrix,
      hash:
        projector.hash ||
        fnv1aHex(
          new Uint8Array(projector.matrix.buffer, projector.matrix.byteOffset, projector.matrix.byteLength),
          `${dim}:custom`
        )
    }
  } else if (projector instanceof Float32Array) {
    projObj = {
      inputDim: Math.floor(projector.length / dim),
      dim,
      matrix: projector,
      hash: fnv1aHex(new Uint8Array(projector.buffer, projector.byteOffset, projector.byteLength), `${dim}:custom`)
    }
  } else {
    projObj = createDeterministicProjector({ inputDim, dim, seed: 112 })
  }

  let mem
  if (wasmBytes || wasmUrl) {
    mem = await createWasmLearnMemory({ dim, mode, eta, beta, wasmBytes, wasmUrl })
  } else if (useWasm) {
    mem = await createWasmLearnMemory({ dim, mode, eta, beta, wasmUrl: DEFAULT_LEARN_WASM_URL }).catch(() =>
      createLearnMemory({ dim, mode, eta, beta })
    )
  } else {
    mem = createLearnMemory({ dim, mode, eta, beta })
  }

  const project = vec => {
    if (!vec || typeof vec.length !== 'number') {
      throw new RangeError('Expected vector')
    }
    return projectFmemVector(vec, projObj.matrix, projObj.inputDim, dim)
  }

  const adaptVector = vec =>
    vec && vec.length === projObj.inputDim && projObj.inputDim !== dim ? project(vec) : vec

  const rejectLoad = reason => {
    mem.reset()
    return { loaded: false, reason }
  }

  return {
    dim,
    inputDim: projObj.inputDim,
    mode,
    backend: mem.backend,
    storageKind,
    storageKey,
    projectorHash: projObj.hash,
    stateBytes: dim * dim * 4,
    project,
    learn: (k, v, s = 1) => mem.learn(adaptVector(k), adaptVector(v), s),
    query: q => mem.query(adaptVector(q)),
    recall: (q, candidates) =>
      mem.recall(
        adaptVector(q),
        candidates.map(cand => {
          const vec = extractCandidateVector(cand)
          if (vec && vec.length === projObj.inputDim && projObj.inputDim !== dim) {
            return cand && typeof cand === 'object' && !ArrayBuffer.isView(cand) && !Array.isArray(cand)
              ? { ...cand, vector: project(vec) }
              : project(vec)
          }
          return cand
        })
      ),
    spectralNorm: () => mem.spectralNorm(),
    frobeniusNorm: () => mem.frobeniusNorm(),
    reset: () => mem.reset(),
    snapshot: () => mem.snapshot(),
    save() {
      const mat = mem.snapshot()
      const u8 = new Uint8Array(mat.buffer, mat.byteOffset, mat.byteLength)
      const serialized = JSON.stringify({
        v: 1,
        dim,
        mode,
        projectorHash: projObj.hash,
        dataB64: encodeBase64(u8)
      })
      try {
        store.setItem(storageKey, serialized)
        return {
          saved: true,
          bytes: u8.byteLength,
          storedChars: serialized.length,
          storageKind
        }
      } catch (err) {
        return {
          saved: false,
          error: err?.message || String(err),
          bytes: u8.byteLength,
          storageKind
        }
      }
    },
    load() {
      let raw
      try {
        raw = store.getItem(storageKey)
      } catch (err) {
        mem.reset()
        return { loaded: false, reason: 'STORAGE_READ_ERROR', error: err?.message || String(err) }
      }
      if (!raw) return { loaded: false, reason: 'EMPTY' }

      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        return rejectLoad('CORRUPT_JSON')
      }

      if (!parsed || parsed.v !== 1 || typeof parsed.dataB64 !== 'string') {
        return rejectLoad('INVALID_PAYLOAD')
      }
      if (parsed.dim !== dim) return rejectLoad('DIM_MISMATCH')
      if (parsed.mode !== mode) return rejectLoad('MODE_MISMATCH')
      if (parsed.projectorHash !== projObj.hash) return rejectLoad('PROJECTOR_MISMATCH')

      const decoded = decodeBase64(parsed.dataB64)
      const expectedBytes = dim * dim * 4
      if (!decoded || decoded.byteLength !== expectedBytes) {
        return rejectLoad(decoded ? 'LENGTH_MISMATCH' : 'CORRUPT_BASE64')
      }

      const aligned = new Uint8Array(expectedBytes)
      aligned.set(decoded)
      const mat = new Float32Array(aligned.buffer)
      for (let i = 0; i < mat.length; i++) {
        if (!Number.isFinite(mat[i])) return rejectLoad('NON_FINITE')
      }

      const specNorm = computeSpectralNorm(mat, dim)
      if (!Number.isFinite(specNorm) || (mode === 'eq822' && specNorm > 1 + 1e-5)) {
        mem.reset()
        return { loaded: false, reason: 'NORM_EXCEEDED', spectralNorm: specNorm }
      }

      mem.restore(mat)
      return { loaded: true, bytes: expectedBytes, spectralNorm: specNorm, storageKind }
    },
    clear() {
      mem.reset()
      try {
        store.removeItem(storageKey)
      } catch {
        // ignore storage clear failures
      }
    }
  }
}
