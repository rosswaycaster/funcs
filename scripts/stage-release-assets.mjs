#!/usr/bin/env node
// Stages the complete v0.1 release asset bundle (manifest, base models, vocabs, cartridges)
// into a local gitignored directory (`release-assets/` by default) and verifies SHA-256 + CRC32.
//
// Usage:
//   node scripts/stage-release-assets.mjs [--out <dir>] [--source <dir>...] [--cache <dir>...] [--allow-partial]

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { crc32 } from '../dist/utils.mjs'
import { inspectFuncBytes } from '../dist/models.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

function parseArgs(argv) {
  const sources = []
  const caches = []
  let outDir = path.join(ROOT, 'release-assets')
  let manifestPath = path.join(ROOT, 'models.manifest.json')
  let allowPartial = false

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out' && i + 1 < argv.length) outDir = path.resolve(argv[++i])
    else if (a.startsWith('--out=')) outDir = path.resolve(a.slice(6))
    else if (a === '--source' && i + 1 < argv.length) sources.push(path.resolve(argv[++i]))
    else if (a.startsWith('--source=')) sources.push(path.resolve(a.slice(9)))
    else if (a === '--cache' && i + 1 < argv.length) caches.push(path.resolve(argv[++i]))
    else if (a.startsWith('--cache=')) caches.push(path.resolve(a.slice(8)))
    else if (a === '--manifest' && i + 1 < argv.length) manifestPath = path.resolve(argv[++i])
    else if (a.startsWith('--manifest=')) manifestPath = path.resolve(a.slice(11))
    else if (a === '--allow-partial') allowPartial = true
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/stage-release-assets.mjs [--out <dir>] [--source <dir>...] [--cache <dir>...] [--manifest <file>] [--allow-partial]')
      process.exit(0)
    } else {
      throw new Error(`Unknown option: ${a}`)
    }
  }
  return { outDir, sources, caches, manifestPath, allowPartial }
}

function resolveContainedPath(baseDir, rel) {
  const baseAbs = path.resolve(baseDir)
  const resolved = path.resolve(baseAbs, String(rel))
  if (!resolved.startsWith(baseAbs + path.sep)) {
    throw new Error(`Unsafe path outside directory "${baseAbs}": ${rel}`)
  }
  return resolved
}

function sha256Hex(u8) {
  return crypto.createHash('sha256').update(u8).digest('hex')
}

function verifyBinaryIntegrity(u8, file, requireMagic = true) {
  if (file.endsWith('.base.func')) {
    if (u8.byteLength >= 4 && u8[0] === 0x46 && u8[1] === 0x4e && u8[2] === 0x43 && u8[3] === 0x32) {
      if (u8.byteLength < 128) throw new Error(`${file}: base-func-v2 too short`)
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
      const expected = dv.getUint32(60, true)
      const actual = crc32(u8.subarray(64))
      if (actual !== expected) {
        throw new Error(`${file}: CRC32 mismatch`)
      }
    } else if (requireMagic) {
      throw new Error(`${file}: invalid base-func-v2 header`)
    }
  } else if (file.endsWith('.func') || file.endsWith('.mem.func')) {
    const info = inspectFuncBytes(u8)
    if (info.crcValid === false) throw new Error(`${file}: payload CRC32 mismatch`)
  }
}

function writeAtomic(destPath, data) {
  const dir = path.dirname(destPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(destPath)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`)
  try {
    fs.writeFileSync(tmp, data)
    fs.renameSync(tmp, destPath)
  } catch (err) {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw err
  }
}

function findArtifact(file, expectedSha, searchDirs) {
  for (const dir of searchDirs) {
    if (!dir || !fs.existsSync(dir)) continue
    const candidate = resolveContainedPath(dir, file)
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const buf = new Uint8Array(fs.readFileSync(candidate))
      if (sha256Hex(buf) === expectedSha) return { path: candidate, bytes: buf }
    }
    // Check direct child files in dir if named differently (e.g. cache aliases)
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || ent.name.startsWith('.')) continue
      if (ent.name === file) continue
      if (/\.(func|fnc2|json|txt)$/i.test(ent.name)) {
        const full = path.join(dir, ent.name)
        const buf = new Uint8Array(fs.readFileSync(full))
        if (sha256Hex(buf) === expectedSha) return { path: full, bytes: buf }
      }
    }
  }
  return null
}

function main() {
  const { outDir, sources, caches, manifestPath, allowPartial } = parseArgs(process.argv.slice(2))
  const manifestText = fs.readFileSync(manifestPath, 'utf8')
  const manifest = JSON.parse(manifestText)

  const searchDirs = [
    ...sources,
    ...sources.map(s => path.join(s, 'cartridges')),
    ...caches,
    path.join(ROOT, 'site', 'funcs'),
    path.join(ROOT, 'cartridges'),
    path.join(ROOT, '.local-models')
  ]
  if (process.env.FUNCS_CACHE_DIR) searchDirs.push(path.resolve(process.env.FUNCS_CACHE_DIR))

  const entries = [
    ...Object.values(manifest.vocabs || {}),
    ...Object.values(manifest.models || {}),
    ...Object.values(manifest.cartridges || {})
  ]

  fs.mkdirSync(outDir, { recursive: true })
  const sums = []
  const missing = []

  const defaultManifestPath = path.join(ROOT, 'models.manifest.json')
  const requireMagic = path.resolve(manifestPath) === defaultManifestPath

  for (const entry of entries) {
    const hit = findArtifact(entry.file, entry.sha256, searchDirs)
    if (!hit) {
      missing.push(entry.file)
      continue
    }
    verifyBinaryIntegrity(hit.bytes, entry.file, requireMagic)
    writeAtomic(resolveContainedPath(outDir, entry.file), hit.bytes)
    sums.push(`${entry.sha256}  ${entry.file}`)
    console.log(`staged ${entry.file} (${hit.bytes.byteLength} B, sha256:${entry.sha256.slice(0, 12)}...)`)
  }

  writeAtomic(path.join(outDir, 'models.manifest.json'), manifestText.endsWith('\n') ? manifestText : `${manifestText}\n`)
  writeAtomic(path.join(outDir, 'SHA256SUMS.txt'), sums.join('\n') + (sums.length ? '\n' : ''))

  if (missing.length > 0 && !allowPartial) {
    console.error(`Missing ${missing.length} release asset(s): ${missing.join(', ')}`)
    process.exit(1)
  }

  console.log(`Staged ${sums.length}/${entries.length} release assets -> ${outDir}`)
}

main()
