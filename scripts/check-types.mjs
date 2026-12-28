import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

function read(rel) {
  const full = resolve(root, rel)
  assert.ok(existsSync(full), `Missing file: ${rel}`)
  return readFileSync(full, 'utf8')
}

function extractDtsValueExports(dtsText, seenFiles = new Set(), baseDir = 'types') {
  const exports = new Set()
  for (const m of dtsText.matchAll(/^export\s+(?:declare\s+)?(?:function|const|let|var|class|enum)\s+([A-Za-z0-9_$]+)/gm)) {
    exports.add(m[1])
  }
  for (const m of dtsText.matchAll(/^export\s*\{([^}]+)\}(?:\s*from\s*['"]([^'"]+)['"])?/gm)) {
    const items = m[1].split(',').map(s => s.trim()).filter(Boolean)
    for (const item of items) {
      if (item.startsWith('type ')) continue
      const alias = item.match(/^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/)
      exports.add(alias ? alias[2] : item)
    }
  }
  for (const m of dtsText.matchAll(/^export\s+\*\s+from\s+['"]([^'"]+)['"]/gm)) {
    const relTarget = resolve(root, baseDir, m[1])
    const relNorm = relTarget.slice(root.length + 1)
    assert.ok(existsSync(relTarget), `Missing re-export target: ${relNorm}`)
    if (!seenFiles.has(relNorm)) {
      seenFiles.add(relNorm)
      for (const name of extractDtsValueExports(read(relNorm), seenFiles, dirname(relNorm))) {
        exports.add(name)
      }
    }
  }
  return exports
}

function validateDtsSyntax(rel, text) {
  for (const m of text.matchAll(/(?:import|export)[\s\S]*?from\s+['"](\.[^'"]+)['"]/g)) {
    const target = resolve(root, dirname(rel), m[1])
    assert.ok(existsSync(target), `${rel}: unresolved relative import ${m[1]}`)
  }

  const stack = []
  const pairs = { '{': '}', '(': ')', '[': ']' }
  const close = new Set(['}', ')', ']'])
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    const next = text[i + 1]
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch
      i++
      while (i < text.length && text[i] !== q) {
        if (text[i] === '\\') i++
        i++
      }
      i++
      continue
    }
    if (pairs[ch]) stack.push(pairs[ch])
    else if (close.has(ch)) {
      const expected = stack.pop()
      assert.equal(ch, expected, `${rel}: mismatched delimiter '${ch}' at offset ${i}`)
    }
    i++
  }
  assert.equal(stack.length, 0, `${rel}: unclosed delimiter(s) ${stack.join(' ')}`)
}

// 1. Verify types/ directory contains one declaration per public entry point
const dtsFiles = readdirSync(resolve(root, 'types')).filter(f => f.endsWith('.d.ts')).sort()
assert.deepEqual(
  dtsFiles,
  ['core.d.ts', 'index.d.ts', 'schemas.d.ts'],
  `types/ must contain strictly core.d.ts, index.d.ts and schemas.d.ts, found: ${dtsFiles.join(', ')}`
)

// 2. Verify exact export parity between src/, dist/, and types/
const expectedExportsByModule = [
  ['schemas.mjs', 'types/schemas.d.ts', ['booking', 'invoice', 'support']],
  ['index.mjs', 'types/index.d.ts', ['configure', 'extract', 'intent', 'preload']],
  [
    'core.mjs',
    'types/core.d.ts',
    ['compose', 'direction', 'normalizeQuantity', 'pipe', 'quantities', 'resolve', 'split', 'splitClauses', 'targets']
  ]
]

const report = []
for (const [modFile, dtsRel, expectedSorted] of expectedExportsByModule) {
  const dtsText = read(dtsRel)
  validateDtsSyntax(dtsRel, dtsText)
  const dtsExports = [...extractDtsValueExports(dtsText, new Set([dtsRel]))].sort()

  assert.deepEqual(
    dtsExports,
    expectedSorted,
    `${dtsRel} value exports mismatch: got [${dtsExports.join(', ')}], expected [${expectedSorted.join(', ')}]`
  )

  for (const dir of [modFile === 'schemas.mjs' ? 'site/data' : 'src', 'dist']) {
    const jsRel = `${dir}/${modFile}`
    assert.ok(existsSync(resolve(root, jsRel)), `Missing module: ${jsRel}`)
    const mod = await import(new URL('../' + jsRel, import.meta.url).href)
    const jsExports = Object.keys(mod).sort()

    assert.deepEqual(
      jsExports,
      expectedSorted,
      `${jsRel} runtime exports mismatch: got [${jsExports.join(', ')}], expected [${expectedSorted.join(', ')}]`
    )
    assert.deepEqual(
      dtsExports,
      jsExports,
      `Export parity mismatch between ${jsRel} (${jsExports.join(', ')}) and ${dtsRel} (${dtsExports.join(', ')})`
    )
    report.push({ module: jsRel, declaration: dtsRel, exports: jsExports })
  }
}

// 3. Ensure dropped internal types do not leak into public declarations
const indexDts = read('types/index.d.ts')
for (const forbiddenType of [
  'SemanticMatcher',
  'SemanticConfig',
  'CompilePreview',
  'preview',
  'applyInstruction',
  'auditChoice',
  'describeRuntime',
  'createSemanticMatcher'
]) {
  assert.ok(
    !new RegExp(`\\b${forbiddenType}\\b`).test(indexDts),
    `types/index.d.ts must not reference dropped symbol "${forbiddenType}"`
  )
}

// 4. Verify package.json exports exposes only ".", "./core" and "./schemas"
const pkg = JSON.parse(read('package.json'))
const exportKeys = Object.keys(pkg.exports || {}).sort()
assert.deepEqual(
  exportKeys,
  ['.', './core', './schemas'],
  `package.json exports must expose only ".", "./core" and "./schemas", found: ${exportKeys.join(', ')}`
)

const expectedMap = {
  './schemas': { import: './dist/schemas.mjs', types: './types/schemas.d.ts' },
  '.': { import: './dist/index.mjs', types: './types/index.d.ts' },
  './core': { import: './dist/core.mjs', types: './types/core.d.ts' }
}
for (const [sub, expected] of Object.entries(expectedMap)) {
  const entry = pkg.exports[sub]
  assert.ok(entry && typeof entry === 'object', `Missing package.json exports["${sub}"]`)
  assert.equal(entry.import, expected.import, `exports["${sub}"].import mismatch`)
  assert.equal(entry.types, expected.types, `exports["${sub}"].types mismatch`)
  assert.ok(existsSync(resolve(root, entry.import)), `Missing file for exports["${sub}"].import: ${entry.import}`)
  assert.ok(existsSync(resolve(root, entry.types)), `Missing file for exports["${sub}"].types: ${entry.types}`)
}

// 5. Run real local node_modules/.bin/tsc --noEmit (fail if missing)
assert.ok(existsSync(resolve(root, 'tsconfig.json')), 'Missing tsconfig.json')
const localTsc = resolve(root, 'node_modules/.bin/tsc')
assert.ok(
  existsSync(localTsc),
  `Missing ${localTsc}. Install devDependencies (typescript) before running test:types.`
)

const tscRes = spawnSync(localTsc, ['--noEmit'], { cwd: root, encoding: 'utf8' })
assert.equal(
  tscRes.status,
  0,
  `tsc --noEmit failed (exit ${tscRes.status}):\n${tscRes.stdout}\n${tscRes.stderr}`
)

console.log('check-types: src + dist + types parity, exports allowlist, and tsc --noEmit passed', report)
