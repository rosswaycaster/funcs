// FIN1 binds normalized regression weights to the frozen encoder and command
// identities. Negative classes follow the menu and can only decline a match.
import { crc32 } from './utils.mjs'

// Only used to decline known negatives. A collision can only cause abstention.
export const rejectionKey = text => crc32(new TextEncoder().encode(text.trim().replace(/\s+/g, ' ').toLowerCase()))

export const isIntentHead = bytes => String.fromCharCode(...bytes.subarray(0, 4)) === 'FIN1'

export function readIntentHead(bytes, model, items) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const end = bytes.length - 4
  if (!isIntentHead(bytes) || end < 12 || end > 262144 || view.getUint32(end, true) !== crc32(bytes.subarray(0, end)))
    throw Error('Intent cartridge CRC32 or length mismatch')
  const start = 8 + view.getUint32(4, true)
  if (start > end) throw Error('Invalid intent metadata')
  const { encoder, questions, negatives, commands, cut, count, samples } = JSON.parse(new TextDecoder().decode(bytes.subarray(8, start)))
  if (encoder !== model || !Array.isArray(commands) || commands.length < 1 || commands.length > 32 ||
    !Array.isArray(negatives) || negatives.length > samples - commands.length || !negatives.every(x => (x >>> 0) === x) ||
    !commands.every(c => Array.isArray(c) && c.length === 2) ||
    !Array.isArray(questions) || questions.length !== commands.length || !questions.every(x => typeof x === 'boolean') ||
    !Number.isInteger(count) || count < commands.length || count > commands.length + 32 ||
    end !== start + count * 384 * 4 || !Number.isFinite(cut) || cut < 0 || cut > 1 ||
    !Number.isInteger(samples) || samples < commands.length || samples > 4096)
    throw Error('Invalid intent cartridge or model')
  const order = [], questionFlags = []
  const labels = new Set(), ids = new Set()
  for (const [id,label] of commands) {
    if (typeof label !== 'string' || !label.trim() || typeof id !== 'string' || !id ||
        ids.has(id) || labels.has(label.toLowerCase())) throw Error('Invalid intent commands')
    ids.add(id)
    labels.add(label.toLowerCase())
    if (items) {
      const i = items.findIndex(x => x.label === label && (x.hasId ? x.id : x.label) === id)
      if (i < 0 || items.length !== commands.length) throw Error('Intent command mismatch. Use the original IDs and labels.')
      questionFlags[i] = questions[order.length]
      order.push(i)
    }
  }
  const weights = Array.from({length:count}, (_,i) => {
    const row = new Float32Array(384)
    let norm = 0
    for (let j = 0; j < row.length; j++) {
      const x = view.getFloat32(start + 4 * (i * 384 + j), true)
      norm += x*x
      row[j] = x
    }
    if (!(Math.abs(norm-1) < 0.001)) throw Error('Invalid intent weights')
    return row
  })
  return { weights, order, cut, negatives: new Set(negatives), questions: questionFlags, info: {
    kind: 'cartridge', format: 'intent-v1', version: 1, base: 'intent', crcValid: true, totalBytes: bytes.length,
    commands: commands.map(([id,label]) => ({id,label})), trainingRows: samples, rejectionClasses: count - commands.length
  } }
}
