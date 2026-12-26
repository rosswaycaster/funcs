// Binary codec for portable fixed-size `.mem.func` (`learn-memory-v1`) `.learn()` fast-weight memories.
// Browser-safe & Node-safe (zero node:* imports).

import {
  computeSpectralNorm,
  crc32,
  sha256Bytes
} from './utils.mjs'

export const FMEM_MAGIC = 'FMEM'
export const FMEM_VERSION = 1

export const FMEM_FLAG_HAS_INDEX = 1 << 0
export const FMEM_FLAG_EQ822 = 1 << 1
export const FMEM_FLAG_KIND_EXTRACT = 1 << 2

export const FMEM_DTYPE_F32 = 0
export const FMEM_DTYPE_INT8 = 1

const HEADER_BYTES = 64

function toUint8Array(bytes) {
  if (bytes instanceof Uint8Array) return bytes
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes)
  if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  throw new TypeError('Expected Uint8Array or ArrayBuffer for .mem.func bytes')
}

function bytesToHex(u8) {
  let out = ''
  for (let i = 0; i < u8.length; i++) out += u8[i].toString(16).padStart(2, '0')
  return out
}

function isAllZero(u8) {
  for (let i = 0; i < u8.length; i++) {
    if (u8[i] !== 0) return false
  }
  return true
}

export function computeFmemCompatHash({ kind = 'intent', inputDim = 0, dim = 64, projectorSeed = 112 } = {}) {
  const canonical = JSON.stringify({
    kind: kind === 'extract' ? 'extract' : 'intent',
    inputDim: Number(inputDim) || 0,
    dim: Number(dim) || 64,
    projectorSeed: Number(projectorSeed) || 0
  })
  const digest = sha256Bytes(new TextEncoder().encode(canonical))
  return digest.slice(0, 8)
}

function normalizeDtype(dtype) {
  if (dtype === undefined || dtype === null || dtype === 'f32' || dtype === FMEM_DTYPE_F32) return FMEM_DTYPE_F32
  if (dtype === 'int8' || dtype === FMEM_DTYPE_INT8) return FMEM_DTYPE_INT8
  throw new RangeError(`Unsupported .mem.func dtype: ${dtype}`)
}

export function encodeFmem({
  dim = 64,
  dtype = 'f32',
  inputDim = 0,
  stepCount = 0,
  eq822 = true,
  kind = 'intent',
  compatHash = undefined,
  labels = [],
  projectorSeed = undefined,
  matrix
} = {}) {
  if (!Number.isInteger(dim) || dim < 1 || dim > 128) {
    throw new RangeError(`.mem.func dim must be 1..128, got ${dim}`)
  }
  const dtypeCode = normalizeDtype(dtype)
  const memKind = kind === 'extract' ? 'extract' : 'intent'
  const seed = projectorSeed ?? (memKind === 'extract' ? 114 : 112)
  const n = dim * dim
  if (!matrix || typeof matrix.length !== 'number' || matrix.length !== n) {
    throw new RangeError(`.mem.func matrix must have length ${n}`)
  }
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(matrix[i])) {
      throw new RangeError(`.mem.func matrix contains non-finite value at index ${i}`)
    }
  }

  const labelList = Array.isArray(labels) ? labels : []
  const labelIndexObj = {
    kind: memKind,
    labels: labelList,
    projectorSeed: seed,
    inputDim: Number(inputDim) || 0
  }
  const indexBytesU8 = new TextEncoder().encode(JSON.stringify(labelIndexObj))

  let flags = FMEM_FLAG_HAS_INDEX
  if (eq822) flags |= FMEM_FLAG_EQ822
  if (memKind === 'extract') flags |= FMEM_FLAG_KIND_EXTRACT

  let matrixBytesLen
  let matrixBytesU8
  let matrixScale
  let spectralNorm

  if (dtypeCode === FMEM_DTYPE_F32) {
    matrixBytesLen = n * 4
    matrixBytesU8 = new Uint8Array(matrixBytesLen)
    const mdv = new DataView(matrixBytesU8.buffer)
    const f32 = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      f32[i] = matrix[i]
      mdv.setFloat32(i * 4, f32[i], true)
    }
    matrixScale = 1.0
    spectralNorm = computeSpectralNorm(f32, dim)
    if (!Number.isFinite(spectralNorm) || (eq822 && spectralNorm > 1.0 + 1e-4)) {
      throw new RangeError(`.mem.func f32 spectralNorm ${spectralNorm} exceeds 1.0`)
    }
  } else {
    matrixBytesLen = n
    let maxAbs = 0
    for (let i = 0; i < n; i++) {
      const a = Math.abs(matrix[i])
      if (a > maxAbs) maxAbs = a
    }
    const s0 = maxAbs > 0 ? maxAbs / 127.0 : 0.0
    const q = new Int8Array(n)
    const qF32 = new Float32Array(n)
    if (s0 > 0) {
      for (let i = 0; i < n; i++) {
        const qv = Math.max(-127, Math.min(127, Math.round(matrix[i] / s0)))
        q[i] = qv
        qF32[i] = qv
      }
    }
    const sigmaQ = computeSpectralNorm(qF32, dim)
    if (eq822 && sigmaQ > 0 && sigmaQ * s0 > 1.0 - 1e-5) {
      matrixScale = (1.0 - 1e-5) / sigmaQ
    } else {
      matrixScale = s0
    }
    spectralNorm = sigmaQ * matrixScale
    matrixBytesU8 = new Uint8Array(q.buffer, q.byteOffset, q.byteLength)
  }

  let compatU8
  if (compatHash === null) {
    compatU8 = new Uint8Array(8)
  } else if (compatHash !== undefined) {
    const rawC = toUint8Array(compatHash)
    if (rawC.byteLength !== 8) throw new RangeError(`compatHash must be 8 bytes, got ${rawC.byteLength}`)
    compatU8 = rawC
  } else {
    compatU8 = computeFmemCompatHash({ kind: memKind, inputDim, dim, projectorSeed: seed })
  }

  const totalBytes = HEADER_BYTES + matrixBytesLen + indexBytesU8.byteLength
  const out = new Uint8Array(totalBytes)
  const dv = new DataView(out.buffer)

  out[0] = 0x46; out[1] = 0x4d; out[2] = 0x45; out[3] = 0x4d // 4-byte binary header magic
  dv.setUint32(4, FMEM_VERSION, true)
  dv.setUint32(8, flags >>> 0, true)
  dv.setUint16(12, dim, true)
  dv.setUint16(14, dtypeCode, true)
  dv.setUint32(16, (Number(inputDim) || 0) >>> 0, true)
  dv.setUint32(20, (Number(stepCount) || 0) >>> 0, true)
  dv.setFloat32(24, matrixScale, true)
  dv.setFloat32(28, spectralNorm, true)
  out.set(compatU8, 32)
  dv.setUint32(40, labelList.length >>> 0, true)
  dv.setUint32(44, indexBytesU8.byteLength >>> 0, true)

  out.set(matrixBytesU8, HEADER_BYTES)
  out.set(indexBytesU8, HEADER_BYTES + matrixBytesLen)

  const payloadCrc32 = crc32(out.subarray(HEADER_BYTES))
  dv.setUint32(48, payloadCrc32 >>> 0, true)

  return out
}

function parseFmemHeader(u8) {
  if (u8.byteLength < HEADER_BYTES) {
    throw new Error(`.mem.func buffer too short: ${u8.byteLength} < ${HEADER_BYTES}`)
  }
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3])
  if (magic !== FMEM_MAGIC) {
    throw new Error(`Invalid .mem.func header magic: ${magic}`)
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const version = dv.getUint32(4, true)
  if (version !== FMEM_VERSION) {
    throw new Error(`Unsupported .mem.func version: ${version}`)
  }
  const flags = dv.getUint32(8, true)
  const dim = dv.getUint16(12, true)
  if (dim < 1 || dim > 128) {
    throw new RangeError(`Invalid .mem.func dim: ${dim}`)
  }
  const dtypeCode = dv.getUint16(14, true)
  if (dtypeCode !== FMEM_DTYPE_F32 && dtypeCode !== FMEM_DTYPE_INT8) {
    throw new Error(`Invalid .mem.func dtype: ${dtypeCode}`)
  }
  const inputDim = dv.getUint32(16, true)
  const stepCount = dv.getUint32(20, true)
  const matrixScale = dv.getFloat32(24, true)
  const headerSpectralNorm = dv.getFloat32(28, true)
  const compatHash = u8.slice(32, 40)
  const labelCount = dv.getUint32(40, true)
  const indexBytes = dv.getUint32(44, true)
  const payloadCrc32 = dv.getUint32(48, true)

  const matrixBytesLen = dtypeCode === FMEM_DTYPE_F32 ? dim * dim * 4 : dim * dim
  const expectedTotal = HEADER_BYTES + matrixBytesLen + indexBytes
  if (u8.byteLength < expectedTotal || u8.byteLength !== expectedTotal) {
    throw new Error(`.mem.func byte length mismatch: expected ${expectedTotal}, got ${u8.byteLength}`)
  }

  return {
    version,
    flags,
    eq822: (flags & FMEM_FLAG_EQ822) !== 0,
    kind: (flags & FMEM_FLAG_KIND_EXTRACT) !== 0 ? 'extract' : 'intent',
    dim,
    dtype: dtypeCode === FMEM_DTYPE_INT8 ? 'int8' : 'f32',
    dtypeCode,
    inputDim,
    stepCount,
    matrixScale,
    spectralNorm: headerSpectralNorm,
    compatHash,
    compatHashHex: bytesToHex(compatHash),
    labelCount,
    indexBytes,
    payloadCrc32,
    matrixBytesLen,
    totalBytes: u8.byteLength
  }
}

export function parseFmem(bytes, opts = {}) {
  const u8 = toUint8Array(bytes)
  const header = parseFmemHeader(u8)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)

  const actualCrc = crc32(u8.subarray(HEADER_BYTES))
  if (actualCrc !== header.payloadCrc32) {
    throw new Error(`.mem.func CRC32 mismatch: expected 0x${header.payloadCrc32.toString(16)}, got 0x${actualCrc.toString(16)}`)
  }

  if (opts?.expectedDim !== undefined && header.dim !== opts.expectedDim) {
    throw new RangeError(`.mem.func dim mismatch: expected ${opts.expectedDim}, got ${header.dim}`)
  }
  if (opts?.expectedKind !== undefined && header.kind !== opts.expectedKind) {
    throw new Error(`.mem.func kind mismatch: expected "${opts.expectedKind}", got "${header.kind}"`)
  }
  if (opts?.expectedCompatHash !== undefined && opts.expectedCompatHash !== null) {
    const exp = toUint8Array(opts.expectedCompatHash)
    if (exp.byteLength !== 8) throw new RangeError('expectedCompatHash must be 8 bytes')
    if (!isAllZero(header.compatHash) && !isAllZero(exp)) {
      for (let i = 0; i < 8; i++) {
        if (header.compatHash[i] !== exp[i]) {
          throw new Error(`.mem.func compatHash mismatch: expected ${bytesToHex(exp)}, got ${header.compatHashHex}`)
        }
      }
    }
  }

  if (!Number.isFinite(header.matrixScale) || !Number.isFinite(header.spectralNorm)) {
    throw new Error('.mem.func header contains non-finite scale or spectral norm')
  }

  const n = header.dim * header.dim
  const matrix = new Float32Array(n)
  if (header.dtypeCode === FMEM_DTYPE_F32) {
    for (let i = 0; i < n; i++) {
      const val = dv.getFloat32(HEADER_BYTES + i * 4, true)
      if (!Number.isFinite(val)) {
        throw new Error(`.mem.func matrix contains non-finite value at index ${i}`)
      }
      matrix[i] = val
    }
  } else {
    const sc = header.matrixScale
    for (let i = 0; i < n; i++) {
      const val = dv.getInt8(HEADER_BYTES + i) * sc
      if (!Number.isFinite(val)) {
        throw new Error(`.mem.func matrix contains non-finite dequantized value at index ${i}`)
      }
      matrix[i] = val
    }
  }

  const actualSpectralNorm = computeSpectralNorm(matrix, header.dim)
  if (!Number.isFinite(actualSpectralNorm)) {
    throw new Error('.mem.func computed spectral norm is non-finite')
  }
  if (header.eq822 && actualSpectralNorm > 1.0 + 1e-4) {
    throw new Error(`.mem.func spectral norm ${actualSpectralNorm} exceeds spectral norm bound 1.0`)
  }

  let labelIndex = null
  if (header.indexBytes > 0) {
    const idxStart = HEADER_BYTES + header.matrixBytesLen
    const rawJson = new TextDecoder().decode(u8.subarray(idxStart, idxStart + header.indexBytes))
    labelIndex = JSON.parse(rawJson)
  }

  return {
    header,
    matrix,
    labelIndex,
    spectralNorm: actualSpectralNorm
  }
}

export function inspectFmem(bytes) {
  const u8 = toUint8Array(bytes)
  const header = parseFmemHeader(u8)
  const actualCrc = crc32(u8.subarray(HEADER_BYTES))
  const crcValid = actualCrc === header.payloadCrc32
  let labelIndex = null
  if (crcValid && header.indexBytes > 0) {
    try {
      const idxStart = HEADER_BYTES + header.matrixBytesLen
      labelIndex = JSON.parse(new TextDecoder().decode(u8.subarray(idxStart, idxStart + header.indexBytes)))
    } catch {
      labelIndex = null
    }
  }
  return {
    kind: 'learn-memory',
    memoryKind: header.kind,
    version: header.version,
    dim: header.dim,
    dtype: header.dtype,
    inputDim: header.inputDim,
    stepCount: header.stepCount,
    spectralNorm: header.spectralNorm,
    labelCount: header.labelCount,
    crcValid,
    totalBytes: header.totalBytes,
    compatHashHex: header.compatHashHex,
    labels: labelIndex?.labels ?? null
  }
}
