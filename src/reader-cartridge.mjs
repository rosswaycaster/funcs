// FHD1 contains a fixed-size trained head, schema metadata and no raw training examples.
// 4-byte magic, little-endian metadata length, UTF-8 metadata, int8/f32 head, CRC32.
import { crc32 } from './utils.mjs'
import { compactModels } from './compact-manifest.mjs'
import { readers } from './reader-manifest.mjs'

const HEAD_SIZE = 518708
// FCP1 stores a trained head and a rank-six final-block update.
const compactMagic = [70, 67, 80, 49]
export const isCompact = (bytes) => bytes && compactMagic.every((v, i) => bytes[i] === v)
export const ADAPTER_SIZE = 6 * (512 + 768)
const magic = [70, 72, 68, 49]
// FHY1 uses the same envelope with a learned grammar and a variable-size probe.
const hybridMagic = [70, 72, 89, 49]
export const isHybrid = (bytes) => bytes && hybridMagic.every((v, i) => bytes[i] === v)
export const isHead = (bytes) =>
  isCompact(bytes) || isHybrid(bytes) || (bytes && magic.every((v, i) => bytes[i] === v))

export function fieldLayout(schema) {
  const keys = Object.keys(schema)
  if (!keys.length || keys.length > 20) throw Error('Reader needs 1–20 fields.')
  return keys.map((key) => {
    const f = schema[key]
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) || key in Object.prototype || key === 'prototype')
      throw Error('Invalid field name: ' + key)
    if (!['string', 'number', 'boolean', 'date'].includes(f.type) || f.pattern || f.unit)
      throw Error(
        key +
          ': use a string, number without units, ISO date or boolean for Reader. Other types need Classic.'
      )
    if (f.description != null && typeof f.description !== 'string')
      throw Error('Invalid description for ' + key)
    return [key, f.type, f.description ?? '', !!f.required]
  })
}

export function saveHead(tier, schema, payload, hybrid, compact) {
  if (!hybrid && payload.length !== HEAD_SIZE + (compact ? ADAPTER_SIZE * 4 : 0))
    throw Error('Invalid reader head size')
  const metadata = new TextEncoder().encode(
    JSON.stringify({
      tier,
      assets: (compact ? compactModels : readers)[tier],
      layout: fieldLayout(schema),
      hybrid,
      compact
    })
  )
  if (metadata.length > (hybrid ? 524288 : 65536)) throw Error('Reader metadata is too large')
  const bytes = new Uint8Array(12 + metadata.length + payload.length)
  const view = new DataView(bytes.buffer)
  bytes.set(compact ? compactMagic : hybrid ? hybridMagic : magic)
  view.setUint32(4, metadata.length, true)
  bytes.set(metadata, 8)
  bytes.set(payload, 8 + metadata.length)
  view.setUint32(bytes.length - 4, crc32(bytes.subarray(0, -4)), true)
  return bytes
}

export function parseHead(bytes, schema, expectedTier) {
  if (!isHead(bytes) || bytes.length < 12) throw Error('Expected a Reader, Hybrid or Compact cartridge.')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const n = view.getUint32(4, true)
  const adaptive = isHybrid(bytes)
  const boundary = isCompact(bytes)
  const size = bytes.length - 12 - n
  if (
    adaptive
      ? n > 524288 || size < 12 || size > 8000000
      : n > 65536 || size !== HEAD_SIZE + (boundary ? ADAPTER_SIZE * 4 : 0)
  )
    throw Error('Invalid reader cartridge length')
  if (view.getUint32(bytes.length - 4, true) !== crc32(bytes.subarray(0, -4)))
    throw Error('Reader cartridge CRC32 mismatch')
  const { tier, assets, layout, hybrid, compact } = JSON.parse(
    new TextDecoder().decode(bytes.subarray(8, 8 + n))
  )
  if (
    typeof tier !== 'string' ||
    !Object.hasOwn(readers, tier) ||
    JSON.stringify(assets) !== JSON.stringify((boundary ? compactModels : readers)[tier])
  )
    throw Error('Reader version mismatch. Train with this version of Funcs.')
  if (expectedTier && tier !== expectedTier) throw Error('Reader cartridge requires tier ' + tier)
  if (
    !Array.isArray(layout) ||
    !layout.length ||
    layout.length > 20 ||
    layout.some(
      (row) =>
        !Array.isArray(row) ||
        row.length !== 4 ||
        !row.every((v, i) => typeof v === (i === 3 ? 'boolean' : 'string'))
    )
  )
    throw Error('Invalid reader field layout')
  if (schema && JSON.stringify(layout) !== JSON.stringify(fieldLayout(schema)))
    throw Error('Reader schema mismatch. Use the original field names, order, types and descriptions.')
  if (boundary) {
    if (
      !Number.isInteger(compact?.samples) ||
      compact.samples < 4 ||
      compact.samples > 256 ||
      compact.rank !== 6 ||
      layout.length > 8 ||
      layout.some((row) => row[1] !== 'string') ||
      hybrid !== undefined
    )
      throw Error('Invalid Compact cartridge metadata')
  } else if (compact !== undefined) throw Error('Unexpected Compact metadata')
  if (adaptive) {
    const { samples, punctuation, diverse, support, frames } = hybrid ?? {}
    if (
      layout.some((row) => row[1] !== 'string') ||
      !Number.isInteger(samples) ||
      samples < 4 ||
      samples > 768 ||
      typeof punctuation !== 'boolean' ||
      typeof diverse !== 'string' ||
      diverse.length !== layout.length ||
      /[^01]/.test(diverse) ||
      !Number.isFinite(support) ||
      support < 0 ||
      support > 1 ||
      (support >= 0.75 ? !frames || typeof frames !== 'object' : frames !== null)
    )
      throw Error('Invalid Hybrid cartridge metadata')
  } else if (hybrid !== undefined) throw Error('Unexpected Hybrid metadata')
  return {
    info: {
      kind: 'cartridge',
      format: boundary ? 'compact-v1' : adaptive ? 'hybrid-v1' : 'reader-head-v1',
      ...(boundary ? { trainingRows: compact.samples } : {}),
      ...(adaptive ? { usesFrames: !!hybrid.frames, trainingRows: hybrid.samples } : {}),
      version: 1,
      base: tier,
      tier,
      crcValid: true,
      fields: layout.map((row) => row[0]),
      totalBytes: bytes.byteLength
    },
    payload: bytes.subarray(8 + n, -4),
    hybrid,
    compact
  }
}
