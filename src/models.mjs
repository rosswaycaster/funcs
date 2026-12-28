import { readIntentHead } from './intent-head.mjs'
import { parseHead } from './reader-cartridge.mjs'
// Manifest-driven model resolution, 2-mirror failover, SHA-256 + CRC32 verification,
// and Browser/Node caching.
// Zero node:* import strings; Node builtins accessed lazily via process.getBuiltinModule.

import { crc32, loadAssetBytes, sha256Bytes, sha256Hex } from './utils.mjs'
import { inspectFmem } from './fmem.mjs'
import { inspectPltc } from './pltc-v2.mjs'

const cal = (model, cal_none_bias, field_thresh, presence_thresh, scope_asserted_thresh, durT, emailT) => Object.freeze({
  model,
  cal_temperature: 1.2,
  cal_none_bias,
  field_thresh,
  pres_temperature: 1.0,
  pres_bias: 0.0,
  presence_thresh,
  scope_asserted_thresh,
  per_type_thresholds: Object.freeze({
    string: field_thresh, money: durT, duration: durT, percent: durT,
    number: field_thresh, date: durT, email: emailT, url: emailT, boolean: field_thresh, enum: field_thresh
  })
})

export const MANIFEST = Object.freeze({
  version: '0.2.1',
  mirrors: Object.freeze([
    'https://huggingface.co/rosswaycaster/funcs-v0.1/resolve/main/',
    'https://github.com/rosswaycaster/funcs/releases/download/v0.1.0/'
  ]),
  cdnBaseUrl: 'https://huggingface.co/rosswaycaster/funcs-v0.1/resolve/main/',
  mirrorBaseUrl: 'https://github.com/rosswaycaster/funcs/releases/download/v0.1.0/',
  vocabs: Object.freeze({
    ettin: Object.freeze({
      file: 'ettin.vocab.json', rawBytes: 1877618, gzip9Bytes: 584209,
      sha256: '4d878e31a69de633c35f514907a4bb2c490d8d437d47d4ce76b34bf20d55aeb2', license: 'MIT'
    }),
    minilm6: Object.freeze({
      file: 'minilm6.vocab.txt', rawBytes: 231508, gzip9Bytes: 110507,
      sha256: '07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3', license: 'Apache-2.0'
    })
  }),
  models: Object.freeze({
    light: Object.freeze({
      tier: 'light', file: 'light.base.func', vocab: 'ettin', vocabFile: 'ettin.vocab.json',
      rawBytes: 9381812, gzip9Bytes: 8259519,
      sha256: '07d0198cf8d3c454c9670b2bf41b215f23d0efe61b07f0b1e64bc2abf9df38b3',
      license: 'MIT', backbone: 'jhu-clsp/ettin-encoder-17m', quantization: 'INT4',
      calibration: cal('ettin17m_v8', 0.0, 0.32, 0.55, 0.45, 0.3, 0.28)
    }),
    standard: Object.freeze({
      tier: 'standard', file: 'standard.base.func', vocab: 'ettin', vocabFile: 'ettin.vocab.json',
      rawBytes: 17510644, gzip9Bytes: 15336938,
      sha256: '788e6ce4da29f26d03647df7aa344f3ffb6fb031002af44f3b2046f6993c1495',
      license: 'MIT', backbone: 'jhu-clsp/ettin-encoder-32m', quantization: 'INT4-QAT',
      calibration: cal('ettin32m_v8_qat3', 0.0, 0.34, 0.45, 0.48, 0.34, 0.3)
    }),
    pro: Object.freeze({
      tier: 'pro', file: 'pro.base.func', vocab: 'ettin', vocabFile: 'ettin.vocab.json',
      rawBytes: 36916916, gzip9Bytes: 32086423,
      sha256: '30a63be1fb23518c317f3e0bb8c53054952b3ad7e9209de381ea7bf8a7f21a2d',
      license: 'MIT', backbone: 'jhu-clsp/ettin-encoder-68m', quantization: 'INT4-QAT',
      calibration: cal('ettin68m_v8_qat', 0.2, 0.34, 0.45, 0.48, 0.34, 0.3)
    }),
    intent: Object.freeze({
      tier: 'intent', file: 'intent.base.func', vocab: 'minilm6', vocabFile: 'minilm6.vocab.txt',
      rawBytes: 17675864, gzip9Bytes: 15801472,
      sha256: '3379add479643b6d45f049e6fd3327c51fbe98750c85b91c11ab16a7b182b3a4',
      license: 'Apache-2.0', backbone: 'sentence-transformers/all-MiniLM-L6-v2', quantization: 'INT4',
      calibration: null
    })
  }),
  cartridgeMirrors: Object.freeze([
    'https://huggingface.co/rosswaycaster/funcs-v0.1/resolve/v0.1.1/',
    'https://github.com/rosswaycaster/funcs/releases/download/v0.1.1/'
  ]),
  cartridges: Object.freeze({
    'standard-booking': Object.freeze({
      name: 'booking', file: 'standard-booking.func', base: 'standard', format: 'cartridge-v2',
      rawBytes: 139264, gzip9Bytes: 128878,
      sha256: '8a35db51c7d9383f723e0fe7a74cac5f6b71ef66a068d16b3947f20791c37800',
      license: 'MIT'
    }),
    'standard-invoice': Object.freeze({
      name: 'invoice', file: 'standard-invoice.func', base: 'standard', format: 'cartridge-v2',
      rawBytes: 140432, gzip9Bytes: 129621,
      sha256: '850a87ec2c886e8f419f7fd3a21572da43440b42c13c538197e306d189a63e50',
      license: 'MIT'
    }),
    'standard-support': Object.freeze({
      name: 'support', file: 'standard-support.func', base: 'standard', format: 'cartridge-v2',
      rawBytes: 138672, gzip9Bytes: 128246,
      sha256: '1d4f12a4a450d5929dd25bc6b6b8baab9ef1b5d1e07fe2f2505f0a0c434881ea',
      license: 'MIT'
    }),
    'pro-booking': Object.freeze({
      name: 'booking', file: 'pro-booking.func', base: 'pro', format: 'cartridge-v2',
      rawBytes: 178176, gzip9Bytes: 163922,
      sha256: '4335c22401a2668cba1f4a8acd760982f7f03ef05451608d2b99f370073958e0',
      license: 'MIT'
    }),
    'pro-invoice': Object.freeze({
      name: 'invoice', file: 'pro-invoice.func', base: 'pro', format: 'cartridge-v2',
      rawBytes: 179344, gzip9Bytes: 164768,
      sha256: '27e9b8506691bfc5162c6079e2a7f4184de4a3e15db155ecb4ddeb6fee121a3e',
      license: 'MIT'
    }),
    'pro-support': Object.freeze({
      name: 'support', file: 'pro-support.func', base: 'pro', format: 'cartridge-v2',
      rawBytes: 177584, gzip9Bytes: 163603,
      sha256: '7ec9844d746191c4729c9e2c7fe8484161e4089a1dcf6999ec22e8ec00940431',
      license: 'MIT'
    }),
    booking: Object.freeze({
      name: 'booking', file: 'booking.func', base: 'light', format: 'cartridge-v2',
      rawBytes: 100352, gzip9Bytes: 92947,
      sha256: '84e47abea06ab84320dcb81fa3215b517539fd02d625e08295bf221a172b9187',
      license: 'MIT', blindF1: 0.8589
    }),
    invoice: Object.freeze({
      name: 'invoice', file: 'invoice.func', base: 'light', format: 'cartridge-v2',
      rawBytes: 101520, gzip9Bytes: 94085,
      sha256: 'b042b5c062dda4603cf6ee62cede49fa820b166cdcb3f7243fd63404c07ad9d8',
      license: 'MIT', blindF1: 0.7486
    }),
    support: Object.freeze({
      name: 'support', file: 'support.func', base: 'light', format: 'cartridge-v2',
      rawBytes: 99760, gzip9Bytes: 92654,
      sha256: '66f0a97f0dfc2154787882f2fdaef64c42af51804f5456035ff8609dff66f139',
      license: 'MIT', blindF1: 0.7404
    }),
    editor: Object.freeze({
      name: 'editor', file: 'editor.func', base: 'intent', format: 'cartridge-v1',
      rawBytes: 48480, gzip9Bytes: 46419,
      sha256: '2f06041731b8cd8e3dbfb4e21c3664bf234215604f59ffaba5955be8f972ebec',
      license: 'MIT / Apache-2.0'
    }),
    commerce: Object.freeze({
      name: 'commerce', file: 'commerce.func', base: 'intent', format: 'cartridge-v1',
      rawBytes: 99360, gzip9Bytes: 94117,
      sha256: '9acf874f676d449be72a8a01104ebc0fa939abf43a9467a42bdec628b0f16408',
      license: 'MIT / Apache-2.0'
    })
  })
})

const VALID_TIERS = new Set(['light', 'standard', 'pro'])
const VALID_BACKENDS = new Set(['auto', 'webgpu', 'wasm'])

const _cfg = {
  modelBaseUrl: null,
  modelDir: null,
  cacheDir: null,
  mirrors: [...MANIFEST.mirrors],
  cdnBaseUrl: MANIFEST.mirrors[0],
  mirrorBaseUrl: MANIFEST.mirrors[1] ?? MANIFEST.mirrors[0],
  defaultTier: 'light',
  backend: 'auto'
}

const _inflight = new Map()

function expandHome(p) {
  if (!p || typeof p !== 'string') return p
  if (p === '~' || p.startsWith('~/')) {
    const osMod = globalThis.process?.getBuiltinModule?.('os')
    const home = osMod?.homedir?.() || globalThis.process?.env?.HOME || ''
    return p === '~' ? home : `${home}${p.slice(1)}`
  }
  return p
}

function defaultNodeCacheDir() {
  const proc = globalThis.process
  if (!proc || typeof window !== 'undefined') return null
  const env = proc.env || {}
  if (env.FUNCS_CACHE_DIR) return expandHome(env.FUNCS_CACHE_DIR)
  const pathMod = proc.getBuiltinModule?.('path')
  const osMod = proc.getBuiltinModule?.('os')
  if (!pathMod || !osMod) return null
  const xdg = env.XDG_CACHE_HOME ? expandHome(env.XDG_CACHE_HOME) : pathMod.join(osMod.homedir(), '.cache')
  return pathMod.join(xdg, 'funcs', 'v0.1')
}

export function configure(opts = {}) {
  if (opts && typeof opts === 'object') {
    if ('modelBaseUrl' in opts) _cfg.modelBaseUrl = opts.modelBaseUrl || null
    if ('modelDir' in opts) _cfg.modelDir = opts.modelDir ? expandHome(opts.modelDir) : null
    if ('cacheDir' in opts) _cfg.cacheDir = opts.cacheDir ? expandHome(opts.cacheDir) : null

    if ('mirrors' in opts && opts.mirrors !== undefined) {
      if (!Array.isArray(opts.mirrors)) {
        throw new TypeError('mirrors must be an array of URL strings')
      }
      const cleaned = opts.mirrors.map(u => (typeof u === 'string' ? u.trim() : ''))
      if (!cleaned.length || cleaned.some(u => !u)) {
        throw new RangeError('mirrors must be a non-empty array of non-empty URL strings')
      }
      _cfg.mirrors = [...new Set(cleaned)]
      _cfg.cdnBaseUrl = _cfg.mirrors[0]
      _cfg.mirrorBaseUrl = _cfg.mirrors[1] ?? _cfg.mirrors[0]
    } else if ('cdnBaseUrl' in opts || 'mirrorBaseUrl' in opts) {
      if ('cdnBaseUrl' in opts) _cfg.cdnBaseUrl = opts.cdnBaseUrl || MANIFEST.cdnBaseUrl
      if ('mirrorBaseUrl' in opts) _cfg.mirrorBaseUrl = opts.mirrorBaseUrl || MANIFEST.mirrorBaseUrl
      _cfg.mirrors = [...new Set([_cfg.cdnBaseUrl, _cfg.mirrorBaseUrl].filter(Boolean))]
    }

    if ('defaultTier' in opts && opts.defaultTier !== undefined) {
      if (!VALID_TIERS.has(opts.defaultTier)) throw new RangeError(`Invalid defaultTier: ${opts.defaultTier}`)
      _cfg.defaultTier = opts.defaultTier
    }
    if ('backend' in opts && opts.backend !== undefined) {
      if (!VALID_BACKENDS.has(opts.backend)) throw new RangeError(`Invalid backend: ${opts.backend}`)
      _cfg.backend = opts.backend
    }
  }
  return getConfig()
}

export function getConfig() {
  return {
    ..._cfg,
    mirrors: [..._cfg.mirrors],
    cacheDir: _cfg.cacheDir ?? defaultNodeCacheDir()
  }
}

function abortErr(signal) {
  if (signal?.reason instanceof Error) return signal.reason
  const err = new Error('The operation was aborted')
  err.name = 'AbortError'
  return err
}

function withSignal(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(abortErr(signal))
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortErr(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      v => { signal.removeEventListener('abort', onAbort); resolve(v) },
      e => { signal.removeEventListener('abort', onAbort); reject(e) }
    )
  })
}

function verifyBaseFuncHeaderCrc(u8, label) {
  if (u8.byteLength < 128) throw new Error(`${label}: base-func-v2 file too short (${u8.byteLength})`)
  if (u8[0] !== 0x46 || u8[1] !== 0x4e || u8[2] !== 0x43 || u8[3] !== 0x32) {
    throw new Error(`${label}: invalid base-func-v2 header magic`)
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const expected = dv.getUint32(60, true)
  const actual = crc32(u8.subarray(64))
  if (actual !== expected) {
    throw new Error(`${label}: CRC32 mismatch (expected 0x${expected.toString(16)}, got 0x${actual.toString(16)})`)
  }
}

async function verifyArtifactBytes(u8, entry, isBaseFunc) {
  const actualSha = await sha256Hex(u8)
  if (entry.sha256 && actualSha !== entry.sha256) {
    throw new Error(`SHA-256 mismatch for ${entry.file}: expected ${entry.sha256}, got ${actualSha}`)
  }
  if (isBaseFunc) verifyBaseFuncHeaderCrc(u8, entry.file)
  return actualSha
}

function idbRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('IndexedDB error'))
  })
}

async function openBrowserIdb() {
  const idb = globalThis.indexedDB
  if (!idb) return null
  return new Promise((resolve, reject) => {
    const req = idb.open('funcs-cache-v0.1', 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'))
  })
}

async function readBrowserCache(key) {
  try {
    if (globalThis.caches?.open) {
      const cache = await globalThis.caches.open('funcs-v0.1')
      const match = await cache.match(key)
      if (match) return new Uint8Array(await match.arrayBuffer())
    }
  } catch { /* fall through */ }
  try {
    const db = await openBrowserIdb()
    if (!db) return null
    try {
      const tx = db.transaction('assets', 'readonly')
      const val = await idbRequest(tx.objectStore('assets').get(key))
      return val ? new Uint8Array(val) : null
    } finally { db.close() }
  } catch {
    return null
  }
}

async function writeBrowserCache(key, u8) {
  try {
    if (globalThis.caches?.open) {
      const cache = await globalThis.caches.open('funcs-v0.1')
      await cache.put(key, new Response(u8, { headers: { 'Content-Type': 'application/octet-stream' } }))
      return
    }
  } catch { /* fall through */ }
  try {
    const db = await openBrowserIdb()
    if (!db) return
    try {
      const tx = db.transaction('assets', 'readwrite')
      await idbRequest(tx.objectStore('assets').put(u8, key))
    } finally { db.close() }
  } catch { /* ignore quota errors */ }
}

async function deleteBrowserCache(key) {
  try {
    if (globalThis.caches?.open) {
      const cache = await globalThis.caches.open('funcs-v0.1')
      await cache.delete(key)
    }
  } catch { /* ignore */ }
  try {
    const db = await openBrowserIdb()
    if (!db) return
    try {
      const tx = db.transaction('assets', 'readwrite')
      await idbRequest(tx.objectStore('assets').delete(key))
    } finally { db.close() }
  } catch { /* ignore */ }
}

async function writeNodeCacheAtomic(cacheDir, file, u8) {
  const proc = globalThis.process
  const fsMod = proc?.getBuiltinModule?.('fs/promises')
  const pathMod = proc?.getBuiltinModule?.('path')
  if (!fsMod || !pathMod || !cacheDir) return
  await fsMod.mkdir(cacheDir, { recursive: true })
  const dest = pathMod.join(cacheDir, file)
  const tmp = pathMod.join(cacheDir, `.${file}.${proc.pid}.${Math.random().toString(36).slice(2)}.tmp`)
  try {
    await fsMod.writeFile(tmp, u8)
    await fsMod.rename(tmp, dest)
  } catch (err) {
    try { await fsMod.unlink(tmp) } catch { /* ignore */ }
    throw err
  }
}

async function fetchStreamWithProgress(url, totalHint, file, emit, signal) {
  const res = await fetch(url, signal ? { signal } : undefined)
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`)
  const hdrLen = Number(res.headers?.get?.('content-length'))
  const total = Number.isFinite(hdrLen) && hdrLen > 0 ? hdrLen : (totalHint || 0)
  if (!res.body?.getReader) {
    const u8 = new Uint8Array(await res.arrayBuffer())
    emit({ loaded: u8.byteLength, total: total || u8.byteLength, percent: 100, phase: 'downloading', file })
    return u8
  }
  const reader = res.body.getReader()
  const chunks = []
  let loaded = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      loaded += value.byteLength
      const effTotal = Math.max(total, loaded)
      const percent = effTotal > 0 ? Math.min(99, Math.round((loaded / effTotal) * 100)) : 0
      emit({ loaded, total: effTotal, percent, phase: 'downloading', file })
    }
  }
  const out = new Uint8Array(loaded)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.byteLength
  }
  emit({ loaded, total: Math.max(total, loaded), percent: 100, phase: 'downloading', file })
  return out
}

function joinBase(base, file) {
  return `${String(base).replace(/\/+$/, '')}/${file}`
}

const GITHUB_RELEASES_RE = /^https:\/\/(?:github\.com\/[^/]+\/[^/]+\/releases\/|objects\.githubusercontent\.com\/)/i

function isBrowserContext() {
  return (
    (typeof window !== 'undefined' && typeof document !== 'undefined') ||
    (typeof self !== 'undefined' && typeof self.importScripts === 'function') ||
    typeof WorkerGlobalScope !== 'undefined'
  )
}

async function resolveManifestArtifact(entry, isBaseFunc, cfg, { onProgress, signal } = {}) {
  if (signal?.aborted) throw abortErr(signal)
  const cacheKey = `${MANIFEST.cdnBaseUrl}${entry.file}?sha256=${entry.sha256}`
  const mirrorBases = [...new Set([...(cfg.mirrors || []), cfg.cdnBaseUrl, cfg.mirrorBaseUrl].filter(Boolean))]
  const activeMirrors = isBrowserContext()
    ? mirrorBases.filter(base => !GITHUB_RELEASES_RE.test(base))
    : mirrorBases
  const sourceKey = cfg.modelDir
    ? `dir:${cfg.modelDir}`
    : cfg.modelBaseUrl
      ? `base:${cfg.modelBaseUrl}`
      : `mirrors:${activeMirrors.join('|')}`
  const inflightKey = `${entry.file}:${entry.sha256}:${sourceKey}`

  let existing = _inflight.get(inflightKey)
  if (!existing || existing.ac.signal.aborted) {
    const listeners = new Set()
    const ac = new AbortController()
    let activeWaiters = 0
    const emit = evt => {
      for (const fn of listeners) {
        try { fn(evt) } catch { /* ignore */ }
      }
    }

    const run = (async () => {
      const proc = globalThis.process
      const fsMod = proc?.getBuiltinModule?.('fs/promises')
      const pathMod = proc?.getBuiltinModule?.('path')
      const isNode = Boolean(fsMod && pathMod && typeof window === 'undefined')

      // 1. Self-hosted Node modelDir (0 external requests)
      if (cfg.modelDir && isNode) {
        const filePath = pathMod.join(cfg.modelDir, entry.file)
        const buf = await fsMod.readFile(filePath, { signal: ac.signal })
        const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        emit({ loaded: u8.byteLength, total: u8.byteLength, percent: 100, phase: 'verifying', file: entry.file })
        await verifyArtifactBytes(u8, entry, isBaseFunc)
        emit({ loaded: u8.byteLength, total: u8.byteLength, percent: 100, phase: 'ready', file: entry.file })
        return { bytes: u8, fromCache: true }
      }

      // 2. Self-hosted modelBaseUrl (0 external CDN/mirror requests)
      if (cfg.modelBaseUrl) {
        const url = joinBase(cfg.modelBaseUrl, entry.file)
        const u8 = await fetchStreamWithProgress(url, entry.rawBytes, entry.file, emit, ac.signal)
        emit({ loaded: u8.byteLength, total: u8.byteLength, percent: 100, phase: 'verifying', file: entry.file })
        await verifyArtifactBytes(u8, entry, isBaseFunc)
        emit({ loaded: u8.byteLength, total: u8.byteLength, percent: 100, phase: 'ready', file: entry.file })
        return { bytes: u8, fromCache: false }
      }

      // 3. Persistent local cache check (Node cacheDir or Browser Cache/IDB)
      if (isNode && cfg.cacheDir) {
        const cachedPath = pathMod.join(cfg.cacheDir, entry.file)
        try {
          const buf = await fsMod.readFile(cachedPath, { signal: ac.signal })
          const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
          try {
            await verifyArtifactBytes(u8, entry, isBaseFunc)
            emit({ loaded: u8.byteLength, total: u8.byteLength, percent: 100, phase: 'ready', file: entry.file })
            return { bytes: u8, fromCache: true }
          } catch {
            try { await fsMod.unlink(cachedPath) } catch { /* ignore */ }
          }
        } catch (err) {
          if (err?.name === 'AbortError') throw err
        }
      } else if (!isNode) {
        const cachedU8 = await readBrowserCache(cacheKey)
        if (cachedU8) {
          try {
            await verifyArtifactBytes(cachedU8, entry, isBaseFunc)
            emit({ loaded: cachedU8.byteLength, total: cachedU8.byteLength, percent: 100, phase: 'ready', file: entry.file })
            return { bytes: cachedU8, fromCache: true }
          } catch {
            await deleteBrowserCache(cacheKey)
          }
        }
      }

      // 4. Lazy CDN download with ordered mirror failover + SHA-256/CRC32 per attempt
      const urls = activeMirrors.map(base => joinBase(base, entry.file))
      let downloaded = null
      const errors = []
      for (const url of urls) {
        if (ac.signal.aborted) throw abortErr(ac.signal)
        try {
          const candidate = await fetchStreamWithProgress(url, entry.rawBytes, entry.file, emit, ac.signal)
          emit({ loaded: candidate.byteLength, total: candidate.byteLength, percent: 100, phase: 'verifying', file: entry.file })
          await verifyArtifactBytes(candidate, entry, isBaseFunc)
          downloaded = candidate
          break
        } catch (err) {
          if (err?.name === 'AbortError') throw err
          errors.push({ url, err })
        }
      }
      if (!downloaded) {
        if (errors.length === 1) throw errors[0].err
        const msg = errors
          .map((e, i) => `${i === 0 ? 'Primary' : `Mirror ${i}`} (${e.url}): ${e.err?.message || e.err}`)
          .join('; ')
        throw new Error(msg || `Failed to fetch ${entry.file}`, errors[0] ? { cause: errors[0].err } : undefined)
      }

      if (isNode && cfg.cacheDir) await writeNodeCacheAtomic(cfg.cacheDir, entry.file, downloaded)
      else if (!isNode) await writeBrowserCache(cacheKey, downloaded)

      emit({ loaded: downloaded.byteLength, total: downloaded.byteLength, percent: 100, phase: 'ready', file: entry.file })
      return { bytes: downloaded, fromCache: false }
    })().finally(() => {
      // A retry may already own this key while an aborted load unwinds.
      if (_inflight.get(inflightKey) === existing) _inflight.delete(inflightKey)
    })

    existing = { promise: run, listeners, ac, addWaiter: () => { activeWaiters++ }, dropWaiter: () => { if (--activeWaiters <= 0) ac.abort() } }
    _inflight.set(inflightKey, existing)
  }

  existing.addWaiter()
  if (typeof onProgress === 'function') existing.listeners.add(onProgress)
  let settled = false
  const onCallerAbort = () => {
    if (!settled) {
      settled = true
      existing.dropWaiter()
    }
  }
  signal?.addEventListener?.('abort', onCallerAbort, { once: true })
  try {
    const res = await withSignal(existing.promise, signal)
    settled = true
    return res
  } finally {
    if (!settled) {
      settled = true
      existing.dropWaiter()
    }
    signal?.removeEventListener?.('abort', onCallerAbort)
    if (typeof onProgress === 'function') existing.listeners.delete(onProgress)
  }
}

export async function resolveModelAssets(tierOrCustom = 'light', opts = {}) {
  const cfg = getConfig()
  const signal = opts?.signal
  const onProgress = opts?.onProgress
  if (signal?.aborted) throw abortErr(signal)

  if (typeof tierOrCustom === 'string') {
    const entry = MANIFEST.models[tierOrCustom]
    if (!entry) throw new RangeError(`Unknown model tier: ${tierOrCustom}`)
    const vocabEntry = MANIFEST.vocabs[entry.vocab]
    const [mRes, vRes] = await Promise.all([
      resolveManifestArtifact(entry, true, cfg, { onProgress, signal }),
      vocabEntry ? resolveManifestArtifact(vocabEntry, false, cfg, { signal }) : Promise.resolve(null)
    ])
    return {
      modelBytes: mRes.bytes,
      vocabBytes: vRes ? vRes.bytes : null,
      calibration: entry.calibration || null,
      sha256: entry.sha256,
      fromCache: Boolean(mRes.fromCache && (!vRes || vRes.fromCache))
    }
  }

  if (tierOrCustom && typeof tierOrCustom === 'object') {
    const custom = tierOrCustom
    if (!custom.modelBytes && !custom.modelUrl) {
      return resolveModelAssets(custom.tier || cfg.defaultTier || 'light', opts)
    }
    const modelBytes = custom.modelBytes
      ? await loadAssetBytes(custom.modelBytes, { signal })
      : await loadAssetBytes(custom.modelUrl, { signal })
    let vocabBytes = null
    if (custom.vocabUrl) {
      vocabBytes = await loadAssetBytes(custom.vocabUrl, { signal })
    } else if (typeof custom.vocabText === 'string') {
      vocabBytes = new TextEncoder().encode(custom.vocabText)
    } else if (custom.tokenizerJson) {
      vocabBytes = new TextEncoder().encode(
        typeof custom.tokenizerJson === 'string' ? custom.tokenizerJson : JSON.stringify(custom.tokenizerJson)
      )
    }
    const sha256 = await sha256Hex(modelBytes)
    return {
      modelBytes,
      vocabBytes,
      calibration: custom.calibration || null,
      sha256,
      fromCache: false
    }
  }

  throw new TypeError('resolveModelAssets expects a tier name or options object')
}

export async function preload(target = 'light', opts = {}) {
  const targets = target === 'all' ? ['light', 'standard', 'pro', 'intent'] : [target]
  const results = {}
  for (const t of targets) {
    results[t] = await resolveModelAssets(t, opts)
  }
  return results
}

export async function resolveBinaryResource(urlOrBytes, opts = {}) {
  if (typeof urlOrBytes === 'string' && MANIFEST.cartridges[urlOrBytes]?.name === urlOrBytes &&
      Object.hasOwn(MANIFEST.cartridges, urlOrBytes)) {
    const cfg = getConfig()
    const named = MANIFEST.cartridges[urlOrBytes]
    const tier = opts.tier ?? named.base
    const entry = tier === named.base ? named : MANIFEST.cartridges[tier + '-' + urlOrBytes]
    if (!entry) throw new Error('Cartridge ' + urlOrBytes + ' is incompatible with model tier ' + tier)
    // Only the additional Standard and Pro files live on the versioned mirrors.
    // Leave custom mirrors, modelDir and modelBaseUrl in control of hosting.
    if (entry.base === 'standard' || entry.base === 'pro') {
      if (cfg.mirrors.length === MANIFEST.mirrors.length && cfg.mirrors.every((v, i) => v === MANIFEST.mirrors[i])) {
        cfg.mirrors = MANIFEST.cartridgeMirrors
        cfg.cdnBaseUrl = cfg.mirrors[0]
        cfg.mirrorBaseUrl = cfg.mirrors[1]
      }
    }
    const res = await resolveManifestArtifact(entry, false, cfg, opts)
    return res.bytes
  }
  return loadAssetBytes(urlOrBytes, opts)
}

export function inspectFuncBytes(bytes) {
  const u8 = bytes instanceof Uint8Array
    ? bytes
    : bytes instanceof ArrayBuffer
      ? new Uint8Array(bytes)
      : ArrayBuffer.isView(bytes)
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : null
  if (!u8 || u8.byteLength < 64) {
    throw new Error('Invalid .func binary: buffer too short')
  }

  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3])
  const sha256 = Array.from(sha256Bytes(u8), b => b.toString(16).padStart(2, '0')).join('')

  if (magic === 'FIN1') return { ...readIntentHead(u8, MANIFEST.models.intent.sha256).info, sha256 }
  if (magic === 'FHD1' || magic === 'FHY1' || magic === 'FCP1') return { ...parseHead(u8).info, sha256 }

  if (magic === 'FNC2') {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
    const version = dv.getUint32(4, true)
    const flags = dv.getUint32(8, true)
    const vocabSize = dv.getUint32(12, true)
    const hiddenDim = dv.getUint32(16, true)
    const intermediateDim = dv.getUint32(20, true)
    const numLayers = dv.getUint32(24, true)
    const numHeads = dv.getUint32(32, true)
    const maxSeqLen = dv.getUint32(40, true)
    const numTensors = dv.getUint32(48, true)
    const payloadCrc32 = dv.getUint32(60, true)
    const crcValid = u8.byteLength >= 128 && crc32(u8.subarray(64)) === payloadCrc32
    const known = Object.values(MANIFEST.models).find(m => m.sha256 === sha256) || null
    return {
      kind: 'base-model',
      format: 'base-func-v2',
      version,
      flags,
      vocabSize,
      hiddenDim,
      intermediateDim,
      numLayers,
      numHeads,
      maxSeqLen,
      numTensors,
      crcValid,
      totalBytes: u8.byteLength,
      sha256,
      tier: known?.tier ?? null,
      license: known?.license ?? null,
      backbone: known?.backbone ?? null
    }
  }

  if (magic === 'PLTC') {
    const info = inspectPltc(u8)
    const known = Object.values(MANIFEST.cartridges).find(c => c.sha256 === sha256) || null
    return {
      ...info,
      format: `cartridge-v${info.version}`,
      sha256,
      name: known?.name ?? null,
      base: known?.base ?? null,
      license: known?.license ?? null
    }
  }

  if (magic === 'FMEM') {
    return {
      ...inspectFmem(u8),
      format: 'learn-memory-v1',
      sha256
    }
  }

  throw new Error(`Unknown .func binary magic: ${magic}`)
}
