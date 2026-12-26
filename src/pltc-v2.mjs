// Browser-safe runtime `.func` cartridge v1/v2 binary parser + schema-derived validators.
// Zero node:* imports.

import { crc32, l2NormalizeInPlace } from './utils.mjs'

export const PLTC_MAGIC = 'PLTC'
export const PLTC_V1_VERSION = 1
export const PLTC_V1_MAX_BYTES = 204_800
export const PLTC_V2_VERSION = 2
export const PLTC_V2_MAX_BYTES = 256_000

export const DTYPE_U8 = 0
export const DTYPE_INT4_G64_F16 = 1
export const DTYPE_INT8_ROW_F32 = 2
export const DTYPE_F32 = 3

export const FLAG_TOK_ADAPTER = 1 << 0
export const FLAG_SPAN_ADAPTER = 1 << 1
export const FLAG_FIELD_BANK = 1 << 2
export const FLAG_SCOPE_DELTA = 1 << 3
export const FLAG_PAIR_ADAPTER = 1 << 4
export const FLAG_BOUNDARY_DELTA = 1 << 5
export const FLAG_SPAN_HEAD = 1 << 6
export const FLAG_PRESENCE_ADAPTER = 1 << 7
export const FLAG_JS_VALIDATORS = 1 << 8
export const FLAG_COMPACT_DESC = 1 << 9

const _f16Buf = new ArrayBuffer(4)
const _f16View = new DataView(_f16Buf)

function float16ToFloat32(bits) {
  const sign = (bits & 0x8000) << 16
  const exp = (bits >>> 10) & 0x1f
  const mant = bits & 0x03ff
  let u32
  if (exp === 0) {
    if (mant === 0) {
      u32 = sign
    } else {
      let e = -14
      let m = mant
      while ((m & 0x0400) === 0) {
        m <<= 1
        e--
      }
      m &= 0x03ff
      u32 = sign | ((e + 127) << 23) | (m << 13)
    }
  } else if (exp === 31) {
    u32 = sign | 0x7f800000 | (mant << 13)
  } else {
    u32 = sign | ((exp + 112) << 23) | (mant << 13)
  }
  _f16View.setUint32(0, u32, true)
  return _f16View.getFloat32(0, true)
}

function align16(n) {
  return (n + 15) & ~15
}

function toUint8Array(bytes) {
  if (bytes instanceof Uint8Array) return bytes
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes)
  if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  throw new TypeError('Expected Uint8Array or ArrayBuffer for cartridge bytes')
}

export function deriveSchemaValidators(schema) {
  const fields = []

  function leafDesc(path, key, spec, arrayRoot, subPath, isPrimitiveArray) {
    const entry = {
      path,
      key,
      type: spec.type,
      required: Boolean(spec.required),
      nullable: Boolean(spec.nullable)
    }
    if (arrayRoot !== null) entry.arrayRoot = arrayRoot
    if (subPath !== null) entry.subPath = subPath
    if (isPrimitiveArray) entry.isPrimitiveArray = true
    if (spec.type === 'enum' && Array.isArray(spec.values)) entry.values = spec.values.slice()
    if (spec.unit !== undefined) entry.unit = spec.unit
    if (typeof spec.min === 'number') entry.min = spec.min
    if (typeof spec.max === 'number') entry.max = spec.max
    return entry
  }

  function walk(obj, prefix = '', arrayRoot = null) {
    for (const [key, spec] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${key}` : key
      if (spec.type === 'object') {
        walk(spec.properties, path, arrayRoot)
        continue
      }
      if (spec.type === 'array') {
        const itemPath = `${path}[]`
        if (spec.items.type === 'object') walk(spec.items.properties, itemPath, path)
        else fields.push(leafDesc(itemPath, key, spec.items, path, null, true))
        continue
      }
      const subPath = arrayRoot ? path.slice(arrayRoot.length + 3) : null
      fields.push(leafDesc(path, key, spec, arrayRoot, subPath, false))
    }
  }

  walk(schema)
  return { v: 2, fields }
}

export function validateLeafValue(val, fieldDesc) {
  if (val === undefined) return { ok: false, reason: 'undefined' }
  if (val === null) {
    return fieldDesc.nullable && !fieldDesc.required
      ? { ok: true, value: null }
      : { ok: false, reason: 'null not allowed' }
  }
  const t = fieldDesc.type
  if (t === 'number' || t === 'money' || t === 'duration' || t === 'percent') {
    const n = typeof val === 'number' ? val : Number(String(val).replace(/,/g, ''))
    if (!Number.isFinite(n)) return { ok: false, reason: 'non-finite numeric' }
    if (typeof fieldDesc.min === 'number' && n < fieldDesc.min) return { ok: false, reason: 'below min' }
    if (typeof fieldDesc.max === 'number' && n > fieldDesc.max) return { ok: false, reason: 'above max' }
    return { ok: true, value: n }
  }
  if (t === 'boolean') {
    return typeof val === 'boolean' ? { ok: true, value: val } : { ok: false, reason: 'expected boolean' }
  }
  if (t === 'enum') {
    if (typeof val !== 'string') return { ok: false, reason: 'expected enum string' }
    const hit = (fieldDesc.values || []).find(v => v.toLowerCase() === val.trim().toLowerCase())
    return hit !== undefined ? { ok: true, value: hit } : { ok: false, reason: 'enum mismatch' }
  }
  if (t === 'date') {
    if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val.trim())) {
      return { ok: false, reason: 'expected YYYY-MM-DD' }
    }
    return { ok: true, value: val.trim() }
  }
  if (typeof val !== 'string' || !val.trim()) return { ok: false, reason: 'expected non-empty string' }
  return { ok: true, value: val.trim() }
}

export function parsePltcV1(cartridgeBytes) {
  const u8 = toUint8Array(cartridgeBytes)
  if (u8.byteLength > PLTC_V1_MAX_BYTES) {
    throw new Error(`Cartridge exceeds 200 KB hard cap: ${u8.byteLength} > ${PLTC_V1_MAX_BYTES}`)
  }
  if (u8.byteLength < 64) throw new Error(`Cartridge buffer too short: ${u8.byteLength}`)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3])
  if (magic !== PLTC_MAGIC) throw new Error(`Invalid .func cartridge magic: ${magic}`)

  const version = dv.getUint32(4, true)
  if (version !== PLTC_V1_VERSION) throw new Error(`Unsupported cartridge v1 version: ${version}`)

  const flags = dv.getUint32(8, true)
  const dimS = dv.getUint32(12, true)
  const dimR = dv.getUint32(16, true)
  const numHouseholder = dv.getUint32(20, true)
  const headHidden = dv.getUint32(24, true)
  const numOpts = dv.getUint32(28, true)
  const calT = dv.getFloat32(32, true)
  const calNoneBias = dv.getFloat32(36, true)
  const noulThreshold = dv.getFloat32(40, true)
  const numTensors = dv.getUint32(44, true)
  const payloadCrc = dv.getUint32(48, true)
  const hNone = dv.getUint32(52, true)
  const hNoul = dv.getUint32(56, true)
  const rB = dv.getUint32(60, true)

  const payloadStart = 64 + numTensors * 32
  if (u8.byteLength < payloadStart) throw new Error('Truncated cartridge tensor directory')
  const payload = u8.subarray(payloadStart)
  const actualCrc = crc32(payload)
  if (actualCrc !== payloadCrc) {
    throw new Error(`CRC32 mismatch: expected 0x${payloadCrc.toString(16)}, got 0x${actualCrc.toString(16)}`)
  }

  const tensors = {}
  const tensorMeta = {}
  const payloadDv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)

  for (let i = 0; i < numTensors; i++) {
    const off = 64 + i * 32
    let name = ''
    for (let j = 0; j < 16; j++) {
      const ch = u8[off + j]
      if (ch === 0) break
      name += String.fromCharCode(ch)
    }
    const dtype = dv.getUint32(off + 16, true)
    const rows = dv.getUint32(off + 20, true)
    const cols = dv.getUint32(off + 24, true)
    const tOffset = dv.getUint32(off + 28, true)
    const data = new Float32Array(rows * cols)
    let pos = tOffset

    if (dtype === 0) {
      for (let idx = 0; idx < rows * cols; idx++) {
        data[idx] = payloadDv.getFloat32(pos, true)
        pos += 4
      }
    } else if (dtype === 1) {
      for (let r = 0; r < rows; r++) {
        const scale = payloadDv.getFloat32(pos, true)
        pos += 4
        const rowOff = r * cols
        for (let c = 0; c < cols; c++) data[rowOff + c] = payloadDv.getInt8(pos + c) * scale
        pos += cols
      }
    } else if (dtype === 2) {
      const nGroups = Math.ceil(cols / 64)
      for (let r = 0; r < rows; r++) {
        const rowOff = r * cols
        for (let g = 0; g < nGroups; g++) {
          const gStart = g * 64
          const gLen = Math.min(64, cols - gStart)
          const scale = float16ToFloat32(payloadDv.getUint16(pos, true))
          pos += 2
          const nBytes = Math.ceil(gLen / 2)
          for (let b = 0; b < nBytes; b++) {
            const byteVal = payload[pos + b]
            const c0 = gStart + b * 2
            data[rowOff + c0] = ((byteVal & 0x0f) - 8) * scale
            if (c0 + 1 < gStart + gLen) data[rowOff + c0 + 1] = (((byteVal >>> 4) & 0x0f) - 8) * scale
          }
          pos += nBytes
        }
      }
    } else {
      throw new Error(`Unknown v1 tensor dtype ${dtype} for ${name}`)
    }

    if (name === 'U_householder') {
      for (let r = 0; r < rows; r++) l2NormalizeInPlace(data.subarray(r * cols, (r + 1) * cols))
    }
    tensors[name] = data
    tensorMeta[name] = { dtype, rows, cols, bytes: pos - tOffset }
  }

  return {
    header: {
      version,
      flags,
      dimS,
      dimR,
      numHouseholder,
      headHidden,
      numOpts,
      calT,
      calNoneBias,
      noulThreshold,
      hNone,
      hNoul,
      rB,
      totalBytes: u8.byteLength,
      payloadCrc
    },
    tensorMeta,
    tensors,
    jsValidators: null
  }
}

export function parsePltcV2(cartridgeBytes) {
  const u8 = toUint8Array(cartridgeBytes)
  if (u8.byteLength > PLTC_V2_MAX_BYTES) {
    throw new Error(`Cartridge exceeds 250 KB hard cap: ${u8.byteLength} > ${PLTC_V2_MAX_BYTES}`)
  }
  if (u8.byteLength < 64) throw new Error(`Cartridge buffer too short: ${u8.byteLength}`)

  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3])
  if (magic !== PLTC_MAGIC) throw new Error(`Invalid .func cartridge magic: ${magic}`)

  const version = dv.getUint32(4, true)
  if (version !== PLTC_V2_VERSION) throw new Error(`Unsupported cartridge v2 version: ${version}`)

  const flags = dv.getUint32(8, true)
  if ((flags & FLAG_SPAN_HEAD) === 0) {
    throw new Error('Missing FLAG_SPAN_HEAD in cartridge v2')
  }

  const dimS = dv.getUint32(12, true)
  const headHidden = dv.getUint32(16, true)
  const rankR = dv.getUint32(20, true)
  const numFields = dv.getUint32(24, true)
  const numTensors = dv.getUint32(28, true)
  const payloadCrc32 = dv.getUint32(32, true)
  const calT = dv.getFloat32(36, true)
  const calNoneBias = dv.getFloat32(40, true)
  const scopeAssertedThresh = dv.getFloat32(44, true)
  const maxWidth = dv.getUint32(48, true)
  const topK = dv.getUint32(52, true)
  const maxCands = dv.getUint32(56, true)
  const pairRank = dv.getUint16(60, true)
  const presRank = dv.getUint16(62, true)

  const actualCrc = crc32(u8.subarray(64))
  if (actualCrc !== payloadCrc32) {
    throw new Error(`CRC32 mismatch: expected 0x${payloadCrc32.toString(16)}, got 0x${actualCrc.toString(16)}`)
  }

  const dirEnd = 64 + numTensors * 32
  if (dirEnd > u8.byteLength) throw new Error('Truncated cartridge v2 tensor directory')

  const tensors = {}
  const tensorMeta = {}
  let jsValidators = null

  for (let i = 0; i < numTensors; i++) {
    const off = 64 + i * 32
    let name = ''
    for (let j = 0; j < 16; j++) {
      const ch = u8[off + j]
      if (ch === 0) break
      name += String.fromCharCode(ch)
    }
    const tag = dv.getUint16(off + 16, true)
    const dtype = dv.getUint16(off + 18, true)
    const rows = dv.getUint32(off + 20, true)
    const cols = dv.getUint32(off + 24, true)
    const dataOffset = dv.getUint32(off + 28, true)
    if ((dataOffset & 15) !== 0) throw new Error(`Unaligned tensor offset ${dataOffset} for ${name}`)

    if (dtype === DTYPE_U8) {
      const len = rows * cols
      if (dataOffset + len > u8.byteLength) throw new Error(`Tensor ${name} out of bounds`)
      const slice = u8.slice(dataOffset, dataOffset + len)
      if (name === 'js_validators') {
        jsValidators = JSON.parse(new TextDecoder().decode(slice))
        tensors[name] = jsValidators
      } else {
        tensors[name] = slice
      }
      tensorMeta[name] = { tag, dtype, rows, cols, dataOffset }
    } else if (dtype === DTYPE_F32) {
      const len = rows * cols * 4
      if (dataOffset + len > u8.byteLength) throw new Error(`Tensor ${name} out of bounds`)
      const arr = new Float32Array(rows * cols)
      for (let idx = 0; idx < rows * cols; idx++) arr[idx] = dv.getFloat32(dataOffset + idx * 4, true)
      tensors[name] = arr
      tensorMeta[name] = { tag, dtype, rows, cols, dataOffset }
    } else if (dtype === DTYPE_INT8_ROW_F32) {
      const dataLen = rows * cols
      const scalesOff = align16(dataOffset + dataLen)
      if (scalesOff + rows * 4 > u8.byteLength) throw new Error(`Tensor ${name} out of bounds`)
      const arr = new Float32Array(rows * cols)
      for (let r = 0; r < rows; r++) {
        const sc = dv.getFloat32(scalesOff + r * 4, true)
        const rowOff = r * cols
        for (let c = 0; c < cols; c++) arr[rowOff + c] = dv.getInt8(dataOffset + rowOff + c) * sc
      }
      tensors[name] = arr
      tensorMeta[name] = { tag, dtype, rows, cols, dataOffset, scalesOff }
    } else if (dtype === DTYPE_INT4_G64_F16) {
      if ((cols & 63) !== 0) throw new Error(`INT4 tensor ${name} cols ${cols} not multiple of 64`)
      const dataLen = rows * (cols >>> 1)
      const scalesOff = align16(dataOffset + dataLen)
      const groups = cols >>> 6
      if (scalesOff + rows * groups * 2 > u8.byteLength) throw new Error(`Tensor ${name} out of bounds`)
      const arr = new Float32Array(rows * cols)
      for (let r = 0; r < rows; r++) {
        const rowOff = r * cols
        for (let g = 0; g < groups; g++) {
          const sc = float16ToFloat32(dv.getUint16(scalesOff + (r * groups + g) * 2, true))
          const gSrc = dataOffset + r * (cols >>> 1) + g * 32
          const gDst = rowOff + g * 64
          for (let j = 0; j < 32; j++) {
            const b = u8[gSrc + j]
            arr[gDst + j * 2] = ((b & 0x0f) - 8) * sc
            arr[gDst + j * 2 + 1] = (((b >>> 4) & 0x0f) - 8) * sc
          }
        }
      }
      tensors[name] = arr
      tensorMeta[name] = { tag, dtype, rows, cols, dataOffset, scalesOff }
    } else {
      throw new Error(`Unknown dtype ${dtype} for ${name}`)
    }
  }

  return {
    header: {
      version,
      flags,
      dimS,
      headHidden,
      rankR,
      numFields,
      numTensors,
      payloadCrc32,
      calT,
      calNoneBias,
      scopeAssertedThresh,
      maxWidth,
      topK,
      maxCands,
      pairRank,
      presRank,
      totalBytes: u8.byteLength
    },
    tensorMeta,
    tensors,
    jsValidators
  }
}

export function parsePltc(cartridgeBytes) {
  const u8 = toUint8Array(cartridgeBytes)
  if (u8.byteLength < 64) throw new Error(`Cartridge buffer too short: ${u8.byteLength}`)
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3])
  if (magic !== PLTC_MAGIC) throw new Error(`Invalid .func cartridge magic: ${magic}`)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const version = dv.getUint32(4, true)
  if (version === PLTC_V1_VERSION) return parsePltcV1(u8)
  if (version === PLTC_V2_VERSION) return parsePltcV2(u8)
  throw new Error(`Unsupported cartridge version: ${version}`)
}

export function inspectPltc(cartridgeBytes) {
  const u8 = toUint8Array(cartridgeBytes)
  if (u8.byteLength < 64) throw new Error(`Cartridge buffer too short: ${u8.byteLength}`)
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3])
  if (magic !== PLTC_MAGIC) throw new Error(`Invalid .func cartridge magic: ${magic}`)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const version = dv.getUint32(4, true)
  const flags = dv.getUint32(8, true)
  const dimS = dv.getUint32(12, true)
  if (version === PLTC_V1_VERSION) {
    const numTensors = dv.getUint32(44, true)
    const payloadCrc = dv.getUint32(48, true)
    const payloadStart = 64 + numTensors * 32
    const crcValid = u8.byteLength >= payloadStart && crc32(u8.subarray(payloadStart)) === payloadCrc
    return {
      kind: 'cartridge',
      target: 'intent',
      version,
      flags,
      dimS,
      dimR: dv.getUint32(16, true),
      numOpts: dv.getUint32(28, true),
      numTensors,
      crcValid,
      totalBytes: u8.byteLength
    }
  }
  if (version === PLTC_V2_VERSION) {
    const payloadCrc32 = dv.getUint32(32, true)
    const crcValid = crc32(u8.subarray(64)) === payloadCrc32
    let fields = null
    if (crcValid) {
      try {
        const parsed = parsePltcV2(u8)
        fields = parsed.jsValidators?.fields?.map(f => f.path) ?? null
      } catch {
        fields = null
      }
    }
    return {
      kind: 'cartridge',
      target: 'extract',
      version,
      flags,
      dimS,
      rankR: dv.getUint32(20, true),
      numFields: dv.getUint32(24, true),
      numTensors: dv.getUint32(28, true),
      crcValid,
      totalBytes: u8.byteLength,
      fields
    }
  }
  throw new Error(`Unsupported cartridge version: ${version}`)
}
