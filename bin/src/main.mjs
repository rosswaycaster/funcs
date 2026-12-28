import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { inspectFuncBytes } from '../../dist/models.mjs'
import { crc32 } from '../../dist/utils.mjs'

// Read the checked-in catalog from the package, never from the remote source.
const MANIFEST = JSON.parse(await fs.readFile(new URL('../../models.manifest.json', import.meta.url), 'utf8'))

const USAGE = `funcs v${MANIFEST.version} — local AI functions & .func artifact CLI

Usage:
  funcs pull <light|standard|pro|intent|all...> --out <dir> [--source <dir-or-url>] [--cartridges]
  funcs train init [task.json|task.ts|task.mjs] [--intent]
  funcs train <task.json|task.ts|task.mjs> [--tier light|standard|pro|all|intent] [--augment] [--out <dir>] [--model-dir <dir>] [--json]
  funcs inspect <file.func> [--json]
  funcs verify <dir>
  funcs --help
`

function die(msg, code = 1) {
  console.error(`funcs: ${msg}`)
  process.exit(code)
}

function parseFlags(args) {
  const pos = []
  const flags = {}
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--help' || a === '-h') flags.help = true
    else if (a === '--version' || a === '-v') flags.version = true
    else if (a === '--json') flags.json = true
    else if (a === '--cartridges') flags.cartridges = true
    else if (a.startsWith('--out=')) flags.out = a.slice(6)
    else if (a === '--out' && i + 1 < args.length) flags.out = args[++i]
    else if (a.startsWith('--source=')) flags.source = a.slice(9)
    else if (a === '--source' && i + 1 < args.length) flags.source = args[++i]
    else if (a.startsWith('-')) die(`Unknown option: ${a}`)
    else pos.push(a)
  }
  return { pos, flags }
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

function verifyCrcIfBinary(u8, file) {
  if (file.endsWith('.base.func')) {
    if (u8.byteLength < 128 || u8[0] !== 0x46 || u8[1] !== 0x4e || u8[2] !== 0x43 || u8[3] !== 0x32) {
      throw new Error(`${file}: invalid base-func-v2 header`)
    }
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
    const expected = dv.getUint32(60, true)
    const actual = crc32(u8.subarray(64))
    if (actual !== expected) {
      throw new Error(`${file}: CRC32 mismatch (expected 0x${expected.toString(16)}, got 0x${actual.toString(16)})`)
    }
  } else if (file.endsWith('.func') || file.endsWith('.mem.func')) {
    const info = inspectFuncBytes(u8)
    if (info.crcValid === false) {
      throw new Error(`${file}: payload CRC32 mismatch`)
    }
  }
}

function verifyFetchedEntry(bytes, entry) {
  const actualSha = sha256Hex(bytes)
  if (entry.sha256 && actualSha !== entry.sha256) {
    throw new Error(`SHA-256 mismatch for ${entry.file}: expected ${entry.sha256}, got ${actualSha}`)
  }
  verifyCrcIfBinary(bytes, entry.file)
  return actualSha
}

async function fetchVerifiedArtifact(entry, source) {
  if (source) {
    let bytes
    if (/^https?:\/\//i.test(source)) {
      const url = `${source.replace(/\/+$/, '')}/${entry.file}`
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`)
      bytes = new Uint8Array(await res.arrayBuffer())
    } else {
      const dir = source.startsWith('file://') ? fileURLToPath(new URL(source)) : source
      const buf = await fs.readFile(resolveContainedPath(dir, entry.file))
      bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    }
    const actualSha = verifyFetchedEntry(bytes, entry)
    return { bytes, sha256: actualSha }
  }

  const bases = entry.base && entry.file.startsWith(entry.base + '-')
    ? MANIFEST.cartridgeMirrors : MANIFEST.mirrors
  const errors = []
  for (const base of bases) {
    const url = new URL(entry.file, base).href
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`)
      const bytes = new Uint8Array(await res.arrayBuffer())
      const actualSha = verifyFetchedEntry(bytes, entry)
      return { bytes, sha256: actualSha }
    } catch (err) {
      errors.push(`${url}: ${err?.message || err}`)
    }
  }
  throw new Error(`Failed to fetch verified ${entry.file} from all mirrors (${errors.join('; ')})`)
}

async function writeAtomic(destPath, data) {
  const dir = path.dirname(destPath)
  const base = path.basename(destPath)
  await fs.mkdir(dir, { recursive: true })
  const tmp = path.join(dir, `.${base}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`)
  try {
    await fs.writeFile(tmp, data)
    await fs.rename(tmp, destPath)
  } catch (err) {
    try { await fs.unlink(tmp) } catch { /* ignore */ }
    throw err
  }
}

async function cmdPull(pos, flags) {
  if (pos.length === 0) {
    die('Usage: funcs pull <light|standard|pro|intent|all...> --out <dir> [--source <dir-or-url>] [--cartridges]')
  }
  if (!flags.out) die('Missing required --out <dir>')

  const tierSet = new Set()
  for (const arg of pos) {
    if (arg === 'all') {
      for (const t of ['light', 'standard', 'pro', 'intent']) tierSet.add(t)
    } else if (MANIFEST.models[arg]) {
      tierSet.add(arg)
    } else {
      die(`Unknown model tier "${arg}". Expected light | standard | pro | intent | all`)
    }
  }

  const items = new Map()
  for (const t of tierSet) {
    const m = MANIFEST.models[t]
    items.set(m.file, m)
    const v = MANIFEST.vocabs[m.vocab]
    if (v) items.set(v.file, v)
  }
  if (flags.cartridges) {
    for (const c of Object.values(MANIFEST.cartridges)) {
      // The five legacy files are still pulled as before. Avoid fetching a
      // second copy of an alias when we can write it from verified bytes.
      if (c.file.startsWith(c.base + '-') && (!tierSet.has(c.base) || MANIFEST.cartridges[c.name]?.base === c.base)) continue
      items.set(c.file, c)
    }
  }

  const outDir = path.resolve(flags.out)
  await fs.mkdir(outDir, { recursive: true })

  for (const [file, entry] of items) {
    const dest = resolveContainedPath(outDir, file)
    const { bytes, sha256: actualSha } = await fetchVerifiedArtifact(entry, flags.source)
    await writeAtomic(dest, bytes)
    // Keep old flat URLs working and write their identical tier aliases once.
    if (entry.base && file === entry.name + '.func' && tierSet.has(entry.base)) {
      await writeAtomic(resolveContainedPath(outDir, entry.base + '-' + file), bytes)
    }
    console.log(`pulled ${file} (${bytes.byteLength} B, sha256:${actualSha.slice(0, 12)}...)`)
  }

  await writeAtomic(path.join(outDir, 'models.manifest.json'), JSON.stringify(MANIFEST, null, 2) + '\n')
  console.log(`wrote models.manifest.json -> ${outDir}`)
}

async function cmdInspect(pos, flags) {
  const filePath = pos[0]
  if (!filePath) die('Usage: funcs inspect <file.func> [--json]')
  const buf = await fs.readFile(filePath)
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  const info = inspectFuncBytes(u8)
  const known = Object.values(MANIFEST.cartridges).find(c => c.sha256 === info.sha256)
  if (known) Object.assign(info, { name: known.name, base: known.base, license: known.license })
  if (flags.json) {
    console.log(JSON.stringify(info, null, 2))
  } else {
    console.log(`File:       ${filePath}`)
    console.log(`Kind:       ${info.kind} (${info.format})`)
    console.log(`Version:    ${info.version}`)
    console.log(`Size:       ${info.totalBytes} B`)
    console.log(`CRC32:      ${info.crcValid ? 'VALID' : 'INVALID'}`)
    console.log(`SHA-256:    ${info.sha256}`)
    if (info.base) console.log(`Base model: ${info.base}`)
    if (info.tier) console.log(`Tier:       ${info.tier}`)
    if (info.backbone) console.log(`Backbone:   ${info.backbone}`)
    if (info.license) console.log(`License:    ${info.license}`)
    if (info.hiddenDim) console.log(`HiddenDim:  ${info.hiddenDim} (maxSeq=${info.maxSeqLen}, layers=${info.numLayers})`)
    if (info.dim) console.log(`MemoryDim:  ${info.dim}x${info.dim} (${info.dtype}, steps=${info.stepCount}, ||A||_op=${info.spectralNorm.toFixed(6)})`)
    if (info.target) console.log(`Target:     ${info.target} (tensors=${info.numTensors})`)
    if (info.commands) console.log('Commands:   ' + info.commands.map(c => c.label).join(', '))
    if (info.fields) console.log(`Fields:     ${info.fields.join(', ')}`)
  }
  if (!info.crcValid) process.exit(1)
}

async function cmdVerify(pos) {
  const dirArg = pos[0]
  if (!dirArg) die('Usage: funcs verify <dir>')
  const dir = path.resolve(dirArg)

  let manifest = MANIFEST
  const localManifestPath = path.join(dir, 'models.manifest.json')
  try {
    const raw = await fs.readFile(localManifestPath, 'utf8')
    manifest = JSON.parse(raw)
  } catch { /* fallback to bundled MANIFEST */ }

  const allEntries = [
    ...Object.values(manifest.models || {}),
    ...Object.values(manifest.vocabs || {}),
    ...Object.values(manifest.cartridges || {})
  ]
  for (const entry of allEntries) {
    if (entry?.file) resolveContainedPath(dir, entry.file)
    if (entry?.vocabFile) resolveContainedPath(dir, entry.vocabFile)
  }
  const byFile = new Map(allEntries.map(e => [e.file, e]))

  const dirEntries = await fs.readdir(dir, { withFileTypes: true })
  let verifiedCount = 0
  let failures = 0
  const presentModels = []

  for (const ent of dirEntries) {
    if (!ent.isFile()) continue
    if (ent.name === 'models.manifest.json' || ent.name.startsWith('.')) continue
    const full = path.join(dir, ent.name)
    const entry = byFile.get(ent.name)

    if (entry) {
      const buf = await fs.readFile(full)
      const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
      const actualSha = sha256Hex(u8)
      if (actualSha !== entry.sha256) {
        console.error(`FAIL ${ent.name}: SHA-256 mismatch (expected ${entry.sha256}, got ${actualSha})`)
        failures++
        continue
      }
      try {
        verifyCrcIfBinary(u8, ent.name)
      } catch (err) {
        console.error(`FAIL ${ent.name}: ${err.message}`)
        failures++
        continue
      }
      if (entry.tier) presentModels.push(entry)
      console.log(`OK   ${ent.name} (${u8.byteLength} B, sha256:${actualSha.slice(0, 12)}...)`)
      verifiedCount++
    } else if (ent.name.endsWith('.func') || ent.name.endsWith('.mem.func')) {
      try {
        const buf = await fs.readFile(full)
        const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        const info = inspectFuncBytes(u8)
        if (!info.crcValid) throw new Error('CRC32 invalid')
        console.log(`OK   ${ent.name} (${info.kind}, ${u8.byteLength} B)`)
        verifiedCount++
      } catch (err) {
        console.error(`FAIL ${ent.name}: ${err.message}`)
        failures++
      }
    }
  }

  for (const m of presentModels) {
    if (m.vocabFile) {
      const vocabPath = resolveContainedPath(dir, m.vocabFile)
      try {
        await fs.access(vocabPath)
      } catch {
        console.error(`FAIL ${m.file}: missing companion vocab ${m.vocabFile}`)
        failures++
      }
    }
  }

  if (verifiedCount === 0) {
    console.error(`FAIL ${dir}: no .func or manifest assets found`)
    process.exit(1)
  }
  if (failures > 0) {
    console.error(`Verification failed (${failures} error${failures === 1 ? '' : 's'})`)
    process.exit(1)
  }
  console.log(`Verified ${verifiedCount} asset(s) in ${dir}`)
}

async function main() {
  if (process.argv[2] === 'train') {
    const { train } = await import('../train/cli.mjs')
    return train(process.argv.slice(3))
  }
  const { pos, flags } = parseFlags(process.argv.slice(2))
  if (flags.version) {
    console.log(MANIFEST.version)
    return
  }
  if (flags.help || pos.length === 0) {
    console.log(USAGE.trim())
    return
  }
  const [cmd, ...rest] = pos
  if (cmd === 'pull') await cmdPull(rest, flags)
  else if (cmd === 'inspect') await cmdInspect(rest, flags)
  else if (cmd === 'verify') await cmdVerify(rest, flags)
  else die(`Unknown command "${cmd}"\n\n${USAGE.trim()}`)
}

main().catch(err => {
  console.error(`funcs: ${err?.message || err}`)
  process.exit(1)
})
