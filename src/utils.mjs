// Browser-safe & Node-safe shared math, binary, and asset utilities.
// Zero node:* import strings; Node builtins accessed lazily via process.getBuiltinModule.

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    t[i] = c >>> 0
  }
  return t
})()

export function crc32(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let c = 0xffffffff
  for (let i = 0; i < u8.length; i++) c = CRC32_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

export function sha256Bytes(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const cryptoMod = globalThis.process?.getBuiltinModule?.('crypto')
  if (cryptoMod) {
    const dig = cryptoMod.createHash('sha256').update(u8).digest()
    return new Uint8Array(dig.buffer, dig.byteOffset, dig.byteLength)
  }
  const len = u8.length
  const bitLenHi = Math.floor(len / 0x20000000)
  const bitLenLo = (len << 3) >>> 0
  const padLen = ((len + 9 + 63) & ~63)
  const padded = new Uint8Array(padLen)
  padded.set(u8)
  padded[len] = 0x80
  const pdv = new DataView(padded.buffer)
  pdv.setUint32(padLen - 8, bitLenHi, false)
  pdv.setUint32(padLen - 4, bitLenLo, false)

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19
  const w = new Uint32Array(64)
  const rotr = (x, n) => (x >>> n) | (x << (32 - n))

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = pdv.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + temp1) >>> 0
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0
  }
  const out = new Uint8Array(32)
  const odv = new DataView(out.buffer)
  odv.setUint32(0, h0, false); odv.setUint32(4, h1, false)
  odv.setUint32(8, h2, false); odv.setUint32(12, h3, false)
  odv.setUint32(16, h4, false); odv.setUint32(20, h5, false)
  odv.setUint32(24, h6, false); odv.setUint32(28, h7, false)
  return out
}

export async function sha256Hex(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let digestBytes
  const cryptoMod = globalThis.process?.getBuiltinModule?.('crypto')
  if (cryptoMod) {
    return cryptoMod.createHash('sha256').update(u8).digest('hex')
  }
  if (globalThis.crypto?.subtle?.digest) {
    const ab = await globalThis.crypto.subtle.digest('SHA-256', u8)
    digestBytes = new Uint8Array(ab)
  } else {
    digestBytes = sha256Bytes(u8)
  }
  let hex = ''
  for (let i = 0; i < digestBytes.length; i++) hex += digestBytes[i].toString(16).padStart(2, '0')
  return hex
}

export function l2NormalizeInPlace(vec) {
  let ss = 0
  for (let i = 0; i < vec.length; i++) ss += vec[i] * vec[i]
  const inv = 1.0 / Math.max(Math.sqrt(ss), 1e-12)
  for (let i = 0; i < vec.length; i++) vec[i] *= inv
  return vec
}

export function softmaxInPlace(logits) {
  let maxVal = -Infinity
  for (let i = 0; i < logits.length; i++) {
    if (logits[i] > maxVal) maxVal = logits[i]
  }
  let sum = 0
  for (let i = 0; i < logits.length; i++) {
    const e = Math.exp(Math.max(logits[i] - maxVal, -60))
    logits[i] = e
    sum += e
  }
  const inv = sum > 0 ? 1.0 / sum : 1.0 / logits.length
  for (let i = 0; i < logits.length; i++) logits[i] *= inv
  return logits
}

export function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x))
  const e = Math.exp(x)
  return e / (1 + e)
}

export function computeFrobeniusNorm(matrix, dim) {
  const n = dim * dim
  let sumSq = 0
  for (let i = 0; i < n; i++) {
    const x = matrix[i]
    sumSq += x * x
  }
  return Math.sqrt(sumSq)
}

export function computeSpectralNorm(matrix, dim) {
  if (dim <= 0) return 0
  if (dim === 1) return Math.abs(matrix[0])

  let maxAbs = 0
  for (let i = 0; i < dim * dim; i++) {
    const a = Math.abs(matrix[i])
    if (a > maxAbs) maxAbs = a
  }
  if (maxAbs === 0) return 0

  const invScale = 1 / maxAbs
  const g = new Float64Array(dim * dim)
  for (let row = 0; row < dim; row++) {
    const rOff = row * dim
    for (let i = 0; i < dim; i++) {
      const ai = matrix[rOff + i] * invScale
      if (ai === 0) continue
      const gOff = i * dim
      for (let j = i; j < dim; j++) g[gOff + j] += ai * (matrix[rOff + j] * invScale)
    }
  }
  for (let i = 0; i < dim; i++) {
    for (let j = 0; j < i; j++) g[i * dim + j] = g[j * dim + i]
  }

  const d = new Float64Array(dim)
  const e = new Float64Array(dim)
  for (let i = dim - 1; i >= 1; i--) {
    const l = i - 1
    let h = 0
    let scale = 0
    if (l > 0) {
      for (let k = 0; k <= l; k++) scale += Math.abs(g[i * dim + k])
      if (scale === 0) {
        e[i] = g[i * dim + l]
      } else {
        for (let k = 0; k <= l; k++) {
          const v = g[i * dim + k] / scale
          g[i * dim + k] = v
          h += v * v
        }
        const f = g[i * dim + l]
        const gVal = f >= 0 ? -Math.sqrt(h) : Math.sqrt(h)
        e[i] = scale * gVal
        h -= f * gVal
        g[i * dim + l] = f - gVal
        let fAcc = 0
        for (let j = 0; j <= l; j++) {
          let gSum = 0
          for (let k = 0; k <= j; k++) gSum += g[j * dim + k] * g[i * dim + k]
          for (let k = j + 1; k <= l; k++) gSum += g[k * dim + j] * g[i * dim + k]
          e[j] = gSum / h
          fAcc += e[j] * g[i * dim + j]
        }
        const hh = fAcc / (h + h)
        for (let j = 0; j <= l; j++) {
          const fJ = g[i * dim + j]
          const gJ = e[j] - hh * fJ
          e[j] = gJ
          for (let k = 0; k <= j; k++) g[j * dim + k] -= fJ * e[k] + gJ * g[i * dim + k]
        }
      }
    } else {
      e[i] = g[i * dim + l]
    }
    d[i] = h
  }
  e[0] = 0
  for (let i = 0; i < dim; i++) d[i] = g[i * dim + i]
  for (let i = 1; i < dim; i++) e[i - 1] = e[i]
  e[dim - 1] = 0

  let normScale = 0
  for (let i = 0; i < dim; i++) {
    const rowSum = Math.abs(d[i]) + (i < dim - 1 ? Math.abs(e[i]) : 0)
    if (rowSum > normScale) normScale = rowSum
  }

  for (let l = 0; l < dim; l++) {
    let iter = 0
    let m
    do {
      for (m = l; m < dim - 1; m++) {
        const dd = Math.abs(d[m]) + Math.abs(d[m + 1])
        if (Math.abs(e[m]) <= 1e-14 * Math.max(normScale, dd)) break
      }
      if (m !== l) {
        if (iter++ === 120) throw new Error('Tridiagonal QL failed to converge')
        let gVal = (d[l + 1] - d[l]) / (2 * e[l])
        let r = Math.hypot(gVal, 1)
        gVal = d[m] - d[l] + e[l] / (gVal + (gVal >= 0 ? Math.abs(r) : -Math.abs(r)))
        let s = 1
        let c = 1
        let p = 0
        let i
        for (i = m - 1; i >= l; i--) {
          const f = s * e[i]
          const b = c * e[i]
          r = Math.hypot(f, gVal)
          e[i + 1] = r
          if (r === 0) {
            d[i + 1] -= p
            e[m] = 0
            break
          }
          s = f / r
          c = gVal / r
          gVal = d[i + 1] - p
          r = (d[i] - gVal) * s + 2 * c * b
          p = s * r
          d[i + 1] = gVal + p
          gVal = c * r - b
        }
        if (r === 0 && i >= l) continue
        d[l] -= p
        e[l] = gVal
        e[m] = 0
      }
    } while (m !== l)
  }

  let maxEig = 0
  for (let i = 0; i < dim; i++) if (d[i] > maxEig) maxEig = d[i]
  return maxAbs * Math.sqrt(maxEig)
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function buildOrthonormalMatrix(rows, cols, seed) {
  const rng = mulberry32(seed)
  const basis = new Array(rows)
  for (let i = 0; i < rows; i++) {
    const v = new Float64Array(cols)
    for (let j = 0; j < cols; j++) {
      const u1 = Math.max(rng(), 1e-12)
      const u2 = rng()
      v[j] = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
    }
    for (let p = 0; p < i; p++) {
      const bp = basis[p]
      let dot = 0
      for (let j = 0; j < cols; j++) dot += v[j] * bp[j]
      for (let j = 0; j < cols; j++) v[j] -= dot * bp[j]
    }
    let normSq = 0
    for (let j = 0; j < cols; j++) normSq += v[j] * v[j]
    const inv = 1 / Math.sqrt(Math.max(normSq, 1e-18))
    for (let j = 0; j < cols; j++) v[j] *= inv
    basis[i] = v
  }
  const out = new Float32Array(rows * cols)
  for (let i = 0; i < rows; i++) out.set(basis[i], i * cols)
  return out
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_LOOKUP = (() => {
  const arr = new Int16Array(256).fill(-1)
  for (let i = 0; i < B64_CHARS.length; i++) arr[B64_CHARS.charCodeAt(i)] = i
  return arr
})()

export function encodeBase64(u8) {
  let out = ''
  for (let i = 0; i < u8.length; i += 3) {
    const b0 = u8[i]
    const b1 = i + 1 < u8.length ? u8[i + 1] : 0
    const b2 = i + 2 < u8.length ? u8[i + 2] : 0
    const trip = (b0 << 16) | (b1 << 8) | b2
    out += B64_CHARS[(trip >>> 18) & 63]
    out += B64_CHARS[(trip >>> 12) & 63]
    out += i + 1 < u8.length ? B64_CHARS[(trip >>> 6) & 63] : '='
    out += i + 2 < u8.length ? B64_CHARS[trip & 63] : '='
  }
  return out
}

export function decodeBase64(str) {
  if (typeof str !== 'string' || str.length === 0 || str.length % 4 !== 0) return null
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(str)) return null
  const pad = str.endsWith('==') ? 2 : str.endsWith('=') ? 1 : 0
  const byteLen = (str.length / 4) * 3 - pad
  const out = new Uint8Array(byteLen)
  let p = 0
  for (let i = 0; i < str.length; i += 4) {
    const c0 = B64_LOOKUP[str.charCodeAt(i)]
    const c1 = B64_LOOKUP[str.charCodeAt(i + 1)]
    const c2 = str[i + 2] === '=' ? 0 : B64_LOOKUP[str.charCodeAt(i + 2)]
    const c3 = str[i + 3] === '=' ? 0 : B64_LOOKUP[str.charCodeAt(i + 3)]
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return null
    const trip = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3
    if (p < byteLen) out[p++] = (trip >>> 16) & 0xff
    if (p < byteLen) out[p++] = (trip >>> 8) & 0xff
    if (p < byteLen) out[p++] = trip & 0xff
  }
  return out
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    if (signal.reason instanceof Error) throw signal.reason
    const err = new Error('The operation was aborted')
    err.name = 'AbortError'
    throw err
  }
}

export async function loadAssetBytes(urlOrBytes, opts = {}) {
  const signal = opts?.signal
  throwIfAborted(signal)
  if (urlOrBytes instanceof Uint8Array) return urlOrBytes
  if (urlOrBytes instanceof ArrayBuffer) return new Uint8Array(urlOrBytes)
  if (ArrayBuffer.isView(urlOrBytes)) {
    return new Uint8Array(urlOrBytes.buffer, urlOrBytes.byteOffset, urlOrBytes.byteLength)
  }
  const href = urlOrBytes instanceof URL ? urlOrBytes.href : String(urlOrBytes)
  const fsMod = globalThis.process?.getBuiltinModule?.('fs/promises')
  if (fsMod) {
    if (href.startsWith('file:')) {
      const buf = await fsMod.readFile(new URL(href), signal ? { signal } : undefined)
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    }
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href) && typeof window === 'undefined') {
      const buf = await fsMod.readFile(href, signal ? { signal } : undefined)
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    }
  }
  const res = await fetch(href, signal ? { signal } : undefined)
  if (!res.ok) {
    throw new Error(`Failed to fetch asset (${res.status} ${res.statusText}): ${href}`)
  }
  return new Uint8Array(await res.arrayBuffer())
}
