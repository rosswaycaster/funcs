// Browser-safe & Node-safe zero-dependency Funcs WASM SIMD128 inference engine.
// Handles ByteLevelBPE and WordPiece tokenization (with UTF-16 character offsets),
// zero-import WebAssembly instantiation, and reusable I/O scratch buffers.

import { loadAssetBytes } from './utils.mjs'

const DEFAULT_WASM_URL = import.meta.funcsNative ? null : new URL('../assets/fnc2_kernel.wasm', import.meta.url).href

export const FNC2_LOADED_SYMBOL = Symbol.for('funcs.fnc2.loaded')
export { loadAssetBytes }

const COMBINING_MARK_RE = /^\p{M}$/u
const STRIP_ACCENTS_RE = /[\u0300-\u036f]/g

function segmentCharacters(text) {
  const segments = []
  let i = 0
  while (i < text.length) {
    const start = i
    const cp = text.codePointAt(i)
    i += cp > 0xffff ? 2 : 1
    while (i < text.length) {
      const nextCp = text.codePointAt(i)
      if (!COMBINING_MARK_RE.test(String.fromCodePoint(nextCp))) break
      i += nextCp > 0xffff ? 2 : 1
    }
    segments.push({ start, end: i, raw: text.slice(start, i) })
  }
  return segments
}

function buildBytesToUnicode() {
  const bytes = []
  for (let i = 33; i <= 126; i++) bytes.push(i)
  for (let i = 161; i <= 172; i++) bytes.push(i)
  for (let i = 174; i <= 255; i++) bytes.push(i)
  const chars = [...bytes]
  let extra = 0
  for (let b = 0; b < 256; b++) {
    if (!bytes.includes(b)) {
      bytes.push(b)
      chars.push(256 + extra++)
    }
  }
  const map = new Array(256)
  for (let i = 0; i < 256; i++) {
    map[bytes[i]] = String.fromCharCode(chars[i])
  }
  return map
}

function packMenuTokens(tokenizer, query, options, maxSeqLen = 160, maxQueryLen = 56, maxOptLen = 16) {
  const queryIds = tokenizer.encodeNoSpecial(query).slice(0, maxQueryLen)
  const numOpts = Math.max(1, options.length)
  const available = Math.max(numOpts * 2, maxSeqLen - queryIds.length - 3)
  const perOption = Math.max(2, Math.min(maxOptLen, Math.floor(available / numOpts) - 1))
  const ids = [tokenizer.clsId, ...queryIds, tokenizer.sepId]
  const optPos = []

  for (const option of options) {
    let optIds = tokenizer.encodeNoSpecial(String(option)).slice(0, perOption)
    if (ids.length + optIds.length + 2 > maxSeqLen) {
      const remaining = maxSeqLen - ids.length - 2
      if (remaining < 1) {
        optPos.push(ids.length - 1)
        continue
      }
      optIds = optIds.slice(0, remaining)
    }
    optPos.push(ids.length)
    ids.push(tokenizer.optId, ...optIds)
  }
  ids.push(tokenizer.sepId)
  return { ids: ids.slice(0, maxSeqLen), optPos }
}

export class ByteLevelBPETokenizer {
  constructor(tokenizerJson) {
    const rawVocab = tokenizerJson.model?.vocab || tokenizerJson.vocab
    if (!rawVocab || typeof rawVocab !== 'object') {
      throw new TypeError('ByteLevelBPETokenizer requires vocab object')
    }
    this.vocab = new Map(Object.entries(rawVocab))
    this.ranks = new Map()
    const merges = tokenizerJson.model?.merges || tokenizerJson.merges || []
    for (let i = 0; i < merges.length; i++) {
      const merge = merges[i]
      this.ranks.set(Array.isArray(merge) ? `${merge[0]} ${merge[1]}` : merge, i)
    }
    this.byteEncoder = buildBytesToUnicode()
    this.utf8Encoder = new TextEncoder()
    this.cache = new Map()
    this.preTokRegex = /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu

    for (const token of tokenizerJson.added_tokens || []) {
      this.vocab.set(token.content, token.id)
    }
    this.clsId = tokenizerJson.cls_id ?? this.vocab.get('[CLS]') ?? 50281
    this.sepId = tokenizerJson.sep_id ?? this.vocab.get('[SEP]') ?? 50282
    this.padId = tokenizerJson.pad_id ?? this.vocab.get('[PAD]') ?? 50283
    this.unkId = tokenizerJson.unk_id ?? this.vocab.get('[UNK]') ?? 50280
    this.optId = tokenizerJson.fld_id ?? this.vocab.get('[unused0]') ?? 50285
    this.fldId = this.optId
  }

  bpe(token) {
    const cached = this.cache.get(token)
    if (cached !== undefined) return cached
    let word = [...token]
    if (word.length <= 1) {
      this.cache.set(token, word)
      return word
    }
    while (word.length > 1) {
      let bestRank = Infinity
      let bestPair = null
      for (let i = 0; i < word.length - 1; i++) {
        const rank = this.ranks.get(`${word[i]} ${word[i + 1]}`)
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank
          bestPair = [word[i], word[i + 1]]
        }
      }
      if (!bestPair) break
      const [first, second] = bestPair
      const nextWord = []
      let i = 0
      while (i < word.length) {
        if (i < word.length - 1 && word[i] === first && word[i + 1] === second) {
          nextWord.push(first + second)
          i += 2
        } else {
          nextWord.push(word[i++])
        }
      }
      word = nextWord
    }
    if (this.cache.size > 16384) this.cache.clear()
    this.cache.set(token, word)
    return word
  }

  encodeWithOffsets(text) {
    const raw = String(text || '')
    const ids = []
    const offsets = []
    if (!raw) return { ids, offsets }

    let normalizedText = ''
    const normStarts = []
    const normEnds = []
    for (const seg of segmentCharacters(raw)) {
      const nfc = seg.raw.normalize('NFC')
      normalizedText += nfc
      for (let k = 0; k < nfc.length; k++) {
        normStarts.push(seg.start)
        normEnds.push(seg.end)
      }
    }

    for (const match of normalizedText.matchAll(new RegExp(this.preTokRegex.source, 'gu'))) {
      const piece = match[0]
      const pieceStart = match.index
      const byteStarts = []
      const byteEnds = []
      let mapped = ''
      let pos = 0

      while (pos < piece.length) {
        const cp = piece.codePointAt(pos)
        const step = cp > 0xffff ? 2 : 1
        const origStart = normStarts[pieceStart + pos]
        const origEnd = normEnds[pieceStart + pos + step - 1]
        for (const byteVal of this.utf8Encoder.encode(piece.slice(pos, pos + step))) {
          mapped += this.byteEncoder[byteVal]
          byteStarts.push(origStart)
          byteEnds.push(origEnd)
        }
        pos += step
      }

      let cursor = 0
      for (const bpeTok of this.bpe(mapped)) {
        const id = this.vocab.get(bpeTok)
        ids.push(id !== undefined ? id : this.unkId)
        offsets.push([byteStarts[cursor], byteEnds[cursor + bpeTok.length - 1]])
        cursor += bpeTok.length
      }
    }
    return { ids, offsets }
  }

  encodeNoSpecial(text) {
    return this.encodeWithOffsets(text).ids
  }

  encodeSingle(text, maxLen = 128, maxModelSeqLen = 160) {
    const cap = Math.max(0, Math.min(maxLen, maxModelSeqLen) - 2)
    return [this.clsId, ...this.encodeNoSpecial(text).slice(0, cap), this.sepId]
  }

  packMenu(query, options, maxSeqLen = 160, maxQueryLen = 56, maxOptLen = 16) {
    return packMenuTokens(this, query, options, maxSeqLen, maxQueryLen, maxOptLen)
  }
}

export class WordPieceTokenizer {
  constructor(vocabSource) {
    this.vocab = new Map()
    if (typeof vocabSource === 'string') {
      const lines = vocabSource.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        if (lines[i] !== '') this.vocab.set(lines[i], i)
      }
    } else if (vocabSource && (vocabSource.model?.vocab || vocabSource.vocab)) {
      for (const [token, id] of Object.entries(vocabSource.model?.vocab || vocabSource.vocab)) {
        this.vocab.set(token, id)
      }
      for (const token of vocabSource.added_tokens || []) {
        this.vocab.set(token.content, token.id)
      }
    }
    const opts = vocabSource && typeof vocabSource === 'object' ? vocabSource : {}
    this.padId = opts.pad_id ?? this.vocab.get('[PAD]') ?? 0
    this.optId = opts.fld_id ?? this.vocab.get('[unused0]') ?? 1
    this.fldId = this.optId
    this.unkId = opts.unk_id ?? this.vocab.get('[UNK]') ?? 100
    this.clsId = opts.cls_id ?? this.vocab.get('[CLS]') ?? 101
    this.sepId = opts.sep_id ?? this.vocab.get('[SEP]') ?? 102
  }

  static isPunct(cp) {
    return (
      (cp >= 33 && cp <= 47) ||
      (cp >= 58 && cp <= 64) ||
      (cp >= 91 && cp <= 96) ||
      (cp >= 123 && cp <= 126) ||
      /\p{P}/u.test(String.fromCodePoint(cp))
    )
  }

  static isChinese(cp) {
    return (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0xf900 && cp <= 0xfaff)
    )
  }

  encodeWithOffsets(text) {
    const raw = String(text || '')
    const ids = []
    const offsets = []
    if (!raw) return { ids, offsets }

    const basicTokens = []
    let curStr = ''
    let curStarts = []
    let curEnds = []
    const flushWord = () => {
      if (curStr) {
        basicTokens.push({ text: curStr, starts: curStarts, ends: curEnds })
        curStr = ''
        curStarts = []
        curEnds = []
      }
    }

    for (const seg of segmentCharacters(raw)) {
      let cleaned = seg.raw.replace(/[\u0000\uFFFD]/g, '').replace(/[\t\n\r]/g, ' ')
      if (!cleaned) continue
      cleaned = cleaned.toLowerCase().normalize('NFD').replace(STRIP_ACCENTS_RE, '')
      if (!cleaned) continue

      let i = 0
      while (i < cleaned.length) {
        const cp = cleaned.codePointAt(i)
        const step = cp > 0xffff ? 2 : 1
        const ch = cleaned.slice(i, i + step)
        if (/\s/u.test(ch)) {
          flushWord()
        } else if (WordPieceTokenizer.isPunct(cp) || WordPieceTokenizer.isChinese(cp)) {
          flushWord()
          basicTokens.push({
            text: ch,
            starts: new Array(ch.length).fill(seg.start),
            ends: new Array(ch.length).fill(seg.end)
          })
        } else {
          curStr += ch
          for (let k = 0; k < ch.length; k++) {
            curStarts.push(seg.start)
            curEnds.push(seg.end)
          }
        }
        i += step
      }
    }
    flushWord()

    for (const tok of basicTokens) {
      const str = tok.text
      const tokStart = tok.starts[0]
      const tokEnd = tok.ends[tok.ends.length - 1]
      if (str.length > 100) {
        ids.push(this.unkId)
        offsets.push([tokStart, tokEnd])
        continue
      }

      let start = 0
      let isBad = false
      const subIds = []
      const subOffsets = []
      while (start < str.length) {
        let end = str.length
        let foundId
        while (start < end) {
          const piece = (start > 0 ? '##' : '') + str.slice(start, end)
          const id = this.vocab.get(piece)
          if (id !== undefined) {
            foundId = id
            break
          }
          end--
        }
        if (foundId === undefined) {
          isBad = true
          break
        }
        subIds.push(foundId)
        subOffsets.push([tok.starts[start], tok.ends[end - 1]])
        start = end
      }

      if (isBad) {
        ids.push(this.unkId)
        offsets.push([tokStart, tokEnd])
      } else {
        for (let i = 0; i < subIds.length; i++) {
          ids.push(subIds[i])
          offsets.push(subOffsets[i])
        }
      }
    }
    return { ids, offsets }
  }

  encodeNoSpecial(text) {
    return this.encodeWithOffsets(text).ids
  }

  encodeSingle(text, maxLen = 128, maxModelSeqLen = 160) {
    const cap = Math.max(0, Math.min(maxLen, maxModelSeqLen) - 2)
    return [this.clsId, ...this.encodeNoSpecial(text).slice(0, cap), this.sepId]
  }

  packMenu(query, options, maxSeqLen = 160, maxQueryLen = 56, maxOptLen = 16) {
    return packMenuTokens(this, query, options, maxSeqLen, maxQueryLen, maxOptLen)
  }
}

export function buildTokenizer({ tokenizerJson, vocabText }) {
  if (vocabText !== undefined) return new WordPieceTokenizer(vocabText)
  if (tokenizerJson?.model?.type === 'WordPiece' || tokenizerJson?.type === 'wordpiece') {
    return new WordPieceTokenizer(tokenizerJson)
  }
  if (tokenizerJson) return new ByteLevelBPETokenizer(tokenizerJson)
  throw new TypeError('Provide vocabText, vocabUrl, or tokenizerJson')
}

export async function createFnc2Engine({
  wasmBytes,
  wasmUrl,
  modelBytes,
  modelUrl,
  tokenizerJson,
  vocabBytes,
  vocabText,
  vocabUrl,
  onLoaded
} = {}) {
  if (import.meta.funcsNative) throw Error('Use the native model handle')
  if (!modelBytes && !modelUrl) {
    throw new TypeError('createFnc2Engine requires modelBytes or modelUrl')
  }
  if (vocabBytes === undefined && vocabText === undefined && tokenizerJson === undefined && !vocabUrl) {
    throw new TypeError('createFnc2Engine requires vocabBytes, vocabText, tokenizerJson, or vocabUrl')
  }

  const [rawWasm, rawModel, rawTokBytes] = await Promise.all([
    loadAssetBytes(wasmBytes || wasmUrl || DEFAULT_WASM_URL),
    loadAssetBytes(modelBytes || modelUrl),
    vocabBytes !== undefined
      ? loadAssetBytes(vocabBytes)
      : vocabText !== undefined || tokenizerJson !== undefined
        ? Promise.resolve(null)
        : loadAssetBytes(vocabUrl)
  ])

  let tokData = { tokenizerJson, vocabText }
  if (rawTokBytes) {
    const decoded = new TextDecoder().decode(rawTokBytes)
    tokData = decoded.trimStart().startsWith('{')
      ? { tokenizerJson: JSON.parse(decoded) }
      : { vocabText: decoded }
  }
  const tokenizer = buildTokenizer(tokData)

  const wasmModule = await WebAssembly.compile(rawWasm)
  if (WebAssembly.Module.imports(wasmModule).length > 0) {
    throw new Error('fnc2_kernel.wasm must have 0 imports')
  }
  const exports = (await WebAssembly.instantiate(wasmModule, {})).exports

  const modelU8 = rawModel instanceof Uint8Array ? rawModel : new Uint8Array(rawModel)
  const modelPtr = exports.fnc2_alloc(modelU8.byteLength)
  if (!modelPtr) throw new Error('fnc2_alloc failed')
  new Uint8Array(exports.memory.buffer, modelPtr, modelU8.byteLength).set(modelU8)

  const initRc = exports.fnc2_init(modelPtr, modelU8.byteLength)
  if (initRc !== 0) throw new Error(`fnc2_init: ${initRc}`)

  let maxSeqLen = 160
  if (modelU8.byteLength >= 44) {
    const headerMaxSeq = new DataView(modelU8.buffer, modelU8.byteOffset, modelU8.byteLength).getUint32(40, true)
    if (headerMaxSeq >= 16 && headerMaxSeq <= 512) {
      maxSeqLen = headerMaxSeq
    }
  }

  const hiddenDim = typeof exports.fnc2_hidden_dim === 'function' ? exports.fnc2_hidden_dim() : 384
  const idsPtr = exports.fnc2_alloc(maxSeqLen * 4)
  const posPtr = exports.fnc2_alloc(64)
  const outPtr = exports.fnc2_alloc(512)
  const embedIdsPtr = exports.fnc2_alloc(maxSeqLen * 4)
  const embedOutPtr = exports.fnc2_alloc(hiddenDim * 4)
  if (!idsPtr || !posPtr || !outPtr || !embedIdsPtr || !embedOutPtr) {
    throw new Error('fnc2_alloc failed')
  }

  function embed(text, { pooling = 'mean', maxLen = 128 } = {}) {
    if (typeof exports.fnc2_embed !== 'function') {
      throw new Error('No fnc2_embed')
    }
    if (pooling !== 'mean' && pooling !== 'cls') {
      throw new TypeError(`Bad pooling: ${pooling}`)
    }
    const ids = tokenizer.encodeSingle(text, maxLen, maxSeqLen)
    new Uint32Array(exports.memory.buffer, embedIdsPtr, ids.length).set(ids)
    const status = exports.fnc2_embed(embedIdsPtr, ids.length, pooling === 'cls' ? 1 : 0, embedOutPtr)
    if (status !== 0) throw new Error(`fnc2_embed: ${status}`)
    return new Float32Array(exports.memory.buffer, embedOutPtr, hiddenDim).slice()
  }

  function rawRun(query, options, { loopsOverride = 0, haltEps = 0 } = {}) {
    if (!Array.isArray(options) || options.length < 1 || options.length > 16) {
      throw new TypeError('Pass 1..16 options')
    }
    const { ids, optPos } = tokenizer.packMenu(query, options, maxSeqLen)
    new Uint32Array(exports.memory.buffer, idsPtr, ids.length).set(ids)
    new Uint32Array(exports.memory.buffer, posPtr, optPos.length).set(optPos)

    const status = exports.fnc2_decide(
      idsPtr,
      ids.length,
      posPtr,
      optPos.length,
      loopsOverride,
      haltEps,
      outPtr
    )
    if (status !== 0) throw new Error(`fnc2_decide: ${status}`)

    const out = new Float32Array(exports.memory.buffer, outPtr, 128)
    return decodeDecision(out, ids.length)
  }

  globalThis[FNC2_LOADED_SYMBOL] = true
  if (typeof onLoaded === 'function') onLoaded()

  return {
    embed,
    rawRun,
    verifyGolden: () => {
      const rc = exports.fnc2_verify_golden()
      return { ok: rc === 0, rc, maxAbsDiff: exports.fnc2_last_golden_diff() }
    },
    memoryBytes: () => exports.memory.buffer.byteLength,
    hiddenDim,
    maxSeqLen,
    tokenizer
  }
}

export function decodeDecision(out, seqLen) {
  const numOpts = Math.round(out[0])
  const loopsRun = Math.round(out[1])
  const nli = []
  for (let i = 0; i < numOpts; i++) {
    const a = out[28 + i * 3]
    const b = out[29 + i * 3]
    const c = out[30 + i * 3]
    const maxLogit = Math.max(a, b, c)
    const expA = Math.exp(a - maxLogit)
    const expB = Math.exp(b - maxLogit)
    const expC = Math.exp(c - maxLogit)
    const invSum = 1 / (expA + expB + expC)
    nli.push({ entail: expA * invSum, neutral: expB * invSum, contradict: expC * invSum })
  }

  return {
    seqLen,
    loopsRun,
    fpLast: out[2],
    fpHistory: Array.from(out.slice(20, 20 + Math.min(8, loopsRun))),
    pNone: out[3],
    probs: Array.from(out.slice(4, 4 + numOpts)),
    nli
  }
}
