#!/usr/bin/env node
// Zero-dependency ESM dist builder for Funcs.
// Reads clean human-readable src/*.mjs, strips comments and unnecessary whitespace
// with a lexical scanner that preserves strings, template literals, regex literals,
// and ASI newline boundaries, writes dist/*.mjs, and validates every output with `node --check`.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const SRC_DIR = path.join(ROOT, 'src')
const DIST_DIR = path.join(ROOT, 'dist')

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'delete',
  'void',
  'typeof',
  'in',
  'instanceof',
  'new',
  'yield',
  'await',
  'else',
  'do',
  'export',
  'default',
  'of'
])

const STATEMENT_HEADER_KEYWORDS = new Set(['if', 'while', 'for', 'with'])

const MULTI_OPS = [
  '>>>=',
  '===',
  '!==',
  '>>>',
  '<<=',
  '>>=',
  '**=',
  '&&=',
  '||=',
  '??=',
  '...',
  '=>',
  '++',
  '--',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '<<',
  '>>',
  '**',
  '?.',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^='
]

const isIdentStart = ch => /[A-Za-z_$]/.test(ch)
const isIdentChar = ch => /[A-Za-z0-9_$]/.test(ch)
const isDigit = ch => ch >= '0' && ch <= '9'
const isWordChar = ch => /[A-Za-z0-9_$]/.test(ch)

function needsSpaceBetween(prev, next) {
  if (!prev || !next) return false
  const a = prev.text
  const b = next.text
  const aLast = a[a.length - 1]
  const bFirst = b[0]

  if (isWordChar(aLast) && isWordChar(bFirst)) return true
  if (aLast === '/' && bFirst === '/') return true
  if (aLast === '/' && bFirst === '*') return true
  if (aLast === '+' && bFirst === '+') return true
  if (aLast === '-' && bFirst === '-') return true
  if (prev.type === 'number' && bFirst === '.') return true
  if (a === '.' && next.type === 'number') return true
  if (prev.type === 'regex' && isWordChar(bFirst)) return true
  return false
}

function canEndStatement(tok) {
  if (!tok) return false
  if (
    tok.type === 'ident' ||
    tok.type === 'number' ||
    tok.type === 'string' ||
    tok.type === 'regex' ||
    tok.type === 'template_end' ||
    tok.type === 'template_full'
  ) {
    return !new Set([
      'import',
      'export',
      'from',
      'as',
      'const',
      'let',
      'var',
      'function',
      'class',
      'async',
      'await',
      'typeof',
      'void',
      'delete',
      'new',
      'if',
      'else',
      'for',
      'while',
      'do',
      'switch',
      'case',
      'try',
      'catch',
      'finally',
      'of',
      'in',
      'instanceof'
    ]).has(tok.text)
  }
  return [')', ']', '}', '++', '--'].includes(tok.text)
}

function canContinueWithoutNewline(prev, next) {
  if (!prev || !next) return true
  if (prev.type === 'ident' && ['return', 'throw', 'break', 'continue', 'yield'].includes(prev.text)) {
    return false
  }
  if (next.text === '++' || next.text === '--') {
    return false
  }
  if ([';', ',', '(', '[', '{', '=>', ':', '?', '.'].includes(prev.text)) return true
  if ([';', ',', ')', ']', '}', '.', '?.', ':', '?'].includes(next.text)) return true
  if (prev.type === 'op' && !['++', '--'].includes(prev.text)) return true
  if (next.type === 'op' && !['+', '-', '!', '~', '++', '--'].includes(next.text)) return true
  return !canEndStatement(prev)
}

function tokenizeJs(source) {
  const tokens = []
  const n = source.length
  let i = 0
  let sawNewline = false
  let braceDepth = 0
  const templateStack = []
  const parenHeaderStack = []

  const lastToken = () => tokens[tokens.length - 1] || null

  const expectsRegex = () => {
    const prev = lastToken()
    if (!prev) return true
    if (prev.type === 'template_start' || prev.type === 'template_mid') return true
    if (prev.type === 'ident') return REGEX_PRECEDING_KEYWORDS.has(prev.text)
    if (prev.type === 'op') return prev.text !== '++' && prev.text !== '--'
    if (prev.type === 'punct') {
      if (prev.text === ')') return Boolean(prev.isStatementHeaderClose)
      return prev.text !== ']' && prev.text !== '.' && prev.text !== '?.'
    }
    return false
  }

  const pushTok = (type, text, extra = null) => {
    tokens.push({ type, text, precededByNewline: sawNewline, ...(extra || {}) })
    sawNewline = false
  }

  const scanTemplateSegment = isStart => {
    let text = isStart ? '`' : '}'
    while (i < n) {
      const ch = source[i]
      if (ch === '\\') {
        text += source.slice(i, i + 2)
        i += 2
        continue
      }
      if (ch === '`') {
        text += '`'
        i += 1
        pushTok(isStart ? 'template_full' : 'template_end', text)
        return
      }
      if (ch === '$' && source[i + 1] === '{') {
        text += '${'
        i += 2
        braceDepth += 1
        templateStack.push(braceDepth)
        pushTok(isStart ? 'template_start' : 'template_mid', text)
        return
      }
      text += ch
      i += 1
    }
    pushTok(isStart ? 'template_full' : 'template_end', text)
  }

  while (i < n) {
    const ch = source[i]

    if (ch === '\n' || ch === '\r') {
      sawNewline = true
      i += ch === '\r' && source[i + 1] === '\n' ? 2 : 1
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v') {
      i += 1
      continue
    }

    if (ch === '/' && source[i + 1] === '/') {
      i += 2
      while (i < n && source[i] !== '\n' && source[i] !== '\r') i += 1
      continue
    }

    if (ch === '/' && source[i + 1] === '*') {
      i += 2
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n' || source[i] === '\r') sawNewline = true
        i += 1
      }
      i += 2
      continue
    }

    if (ch === '"' || ch === "'") {
      const quote = ch
      let str = ch
      i += 1
      while (i < n) {
        const c = source[i]
        if (c === '\\') {
          str += source.slice(i, i + 2)
          i += 2
          continue
        }
        str += c
        i += 1
        if (c === quote) break
      }
      pushTok('string', str)
      continue
    }

    if (ch === '`') {
      i += 1
      scanTemplateSegment(true)
      continue
    }

    if (ch === '}' && templateStack.length > 0 && templateStack[templateStack.length - 1] === braceDepth) {
      templateStack.pop()
      braceDepth -= 1
      i += 1
      scanTemplateSegment(false)
      continue
    }

    if (ch === '/' && expectsRegex()) {
      let re = '/'
      let inClass = false
      i += 1
      while (i < n) {
        const c = source[i]
        if (c === '\\') {
          re += source.slice(i, i + 2)
          i += 2
          continue
        }
        if (c === '[') inClass = true
        else if (c === ']' && inClass) inClass = false
        else if (c === '/' && !inClass) {
          re += '/'
          i += 1
          while (i < n && /[a-z]/i.test(source[i])) {
            re += source[i]
            i += 1
          }
          break
        }
        re += c
        i += 1
      }
      pushTok('regex', re)
      continue
    }

    if (isDigit(ch) || (ch === '.' && isDigit(source[i + 1] || ''))) {
      let num = ''
      if (ch === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X' || source[i + 1] === 'b' || source[i + 1] === 'B' || source[i + 1] === 'o' || source[i + 1] === 'O')) {
        num = source.slice(i, i + 2)
        i += 2
        while (i < n && /[0-9a-fA-F_]/.test(source[i])) {
          num += source[i]
          i += 1
        }
      } else {
        while (i < n && (isDigit(source[i]) || source[i] === '_' || source[i] === '.')) {
          if (source[i] === '.' && source[i + 1] === '.') break
          num += source[i]
          i += 1
        }
        if ((source[i] === 'e' || source[i] === 'E') && i < n) {
          num += source[i]
          i += 1
          if (source[i] === '+' || source[i] === '-') {
            num += source[i]
            i += 1
          }
          while (i < n && (isDigit(source[i]) || source[i] === '_')) {
            num += source[i]
            i += 1
          }
        }
        if (source[i] === 'n') {
          num += 'n'
          i += 1
        }
      }
      pushTok('number', num)
      continue
    }

    if (isIdentStart(ch)) {
      let ident = ''
      while (i < n && isIdentChar(source[i])) {
        ident += source[i]
        i += 1
      }
      pushTok('ident', ident)
      continue
    }

    let matchedOp = null
    for (const op of MULTI_OPS) {
      if (source.startsWith(op, i)) {
        matchedOp = op
        break
      }
    }
    if (matchedOp) {
      const type = matchedOp === '...' || matchedOp === '=>' || matchedOp === '?.' ? 'punct' : 'op'
      pushTok(type, matchedOp)
      i += matchedOp.length
      continue
    }

    if (ch === '{') braceDepth += 1
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1)
    else if (ch === '(') {
      const prev = lastToken()
      parenHeaderStack.push(Boolean(prev && prev.type === 'ident' && STATEMENT_HEADER_KEYWORDS.has(prev.text)))
    } else if (ch === ')') {
      const isHeaderClose = parenHeaderStack.pop() || false
      pushTok('punct', ')', { isStatementHeaderClose: isHeaderClose })
      i += 1
      continue
    }

    const isOp = '+-*/%<>=!&|^~'.includes(ch)
    pushTok(isOp ? 'op' : 'punct', ch)
    i += 1
  }

  return tokens
}

function minifyJs(source) {
  const tokens = tokenizeJs(source)
  let out = ''
  let prev = null

  for (const tok of tokens) {
    if (prev) {
      if (tok.precededByNewline && !canContinueWithoutNewline(prev, tok)) {
        out += '\n'
      } else if (needsSpaceBetween(prev, tok)) {
        out += ' '
      }
    }
    out += tok.text
    prev = tok
  }

  return out + '\n'
}

async function buildDist() {
  // Keep the local build dependency-free. Compress the published modules
  // individually so their import paths and lazy loading boundaries stay intact.
  const compact = process.argv.includes('--compact')
  const terser = compact ? await import('terser') : null
  fs.mkdirSync(DIST_DIR, { recursive: true })
  const srcFiles = fs
    .readdirSync(SRC_DIR)
    .filter(name => name.endsWith('.mjs'))
    .sort()

  for (const existing of fs.readdirSync(DIST_DIR)) {
    if (existing.endsWith('.mjs') && !srcFiles.includes(existing)) {
      fs.unlinkSync(path.join(DIST_DIR, existing))
    }
  }

  // Keep command-line modules separate from the browser-safe runtime.
  // The local Trainer kits already contain these training-only modules.
  // Pin their exact bytes for the npm CLI. Never trust a model directory's own manifest.
  const kitHashes = {}
  const { files } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json')))
  const kitOnly = new Set(files.filter(entry => entry.startsWith('!dist/')).map(entry => path.basename(entry)))
  // Hybrid fits need the full modules in the existing kit. The npm runtime
  // only needs their inference exports. Pin the kit copies independently.
  const trainingExports = {
    'hybrid-frames.mjs': /^trainFrames$/,
    'hybrid-probe.mjs': /^(?:fitProbe|segments)$/,
    'hybrid-recall.mjs': /^fitRecall$/
  }
  for (const file of [...kitOnly, ...Object.keys(trainingExports)]) {
    const code = minifyJs(fs.readFileSync(path.join(SRC_DIR, file), 'utf8'))
    kitHashes[file] = createHash('sha256').update(code).digest('base64')
  }
  const cli = path.join(ROOT, 'bin')
  fs.mkdirSync(path.join(cli, 'dist'), { recursive: true })
  for (const name of ['main.mjs', 'train.mjs']) {
    const source = fs.readFileSync(path.join(cli, 'src', name), 'utf8')
    const packed = source.replace('import.meta.funcsKit', JSON.stringify(kitHashes))
    const code = compact ? (await terser.minify(packed, { module: true, ecma: 2022 })).code : source
    fs.writeFileSync(path.join(cli, 'dist', name), code)
  }

  let totalRaw = 0
  let totalMin = 0

  const quiet =
    process.argv.includes('--quiet') ||
    process.env.npm_lifecycle_event === 'prepack' ||
    process.env.npm_command === 'pack' ||
    process.env.npm_config_json === 'true'

  for (const file of srcFiles) {
    const srcPath = path.join(SRC_DIR, file)
    const distPath = path.join(DIST_DIR, file)
    const raw = fs.readFileSync(srcPath, 'utf8')
    // The separate native build consumes src/ directly. Let Terser remove
    // native branches and the standalone research memory helpers unused by
    // the two npm entry points. Keep these exports in local builds.
    let web = raw
    if (compact) {
      web = web.replaceAll('import.meta.funcsNative', 'false').replaceAll('import.meta.funcsCompact', 'true')
      // Internal constants and diagnostic functions have no external consumers
      // in the npm package. Removing export lets Terser inline or drop them.
      const internal = {
        ...trainingExports,
        'cartridge.mjs': /^(?:create(?:PersistentLearnMemory|DeterministicProjector|LearnMemory)|computeHouseholderOrthogonalityError|parsePltcCartridge|DTYPE_.*|PLTC_.*|FLAG_.*)$/,
        'extract-neural.mjs': /^(?:checkMentionGuard|segmentSentencesAndClauses|loadNeuralExtractEngine|extractNeuralSpans)$/,
        'guard.mjs': /^(?:parseNumericConstraints|detectSelfContradiction)$/,
        'utils.mjs': /^(?:computeFrobeniusNorm|encodeBase64|decodeBase64)$/,
        'fnc2.mjs': /^(?:FNC2_LOADED_SYMBOL|decodeDecision)$/,
        'fmem.mjs': /^FMEM_/,
        'pltc-v2.mjs': /^(?:PLTC_MAGIC|DTYPE_INT.*|PLTC_V[12]_VERSION|PLTC_V1_MAX_BYTES|FLAG_(?:TOK_ADAPTER|SCOPE_DELTA|PAIR_ADAPTER|PRESENCE_ADAPTER))$/
      }[file]
      if (internal) {
        web = web.replace(/^export ((?:async )?(?:function|const) (\w+))/gm,
          (all, decl, name) => internal.test(name) ? decl : all)
      }
      if (file === 'cartridge.mjs') {
        // The private runner is used by intent.create(). Its diagnostic
        // closure would otherwise keep the orthogonality check reachable.
        web = web
          .replace(/^  (?:computeFrobeniusNorm|encodeBase64|decodeBase64),\n/gm, '')
          .replace(/^export \{ crc32, computeFrobeniusNorm, computeSpectralNorm \}$/m, '')
          .replace(/^    orthogonalityError: .*$/m, '')
      }
      if (file === 'models.mjs') {
        // The CLI already ships this catalog. Reuse its entries in the packed
        // runtime while retaining the short-name aliases of the embedded copy.
        web = web.replace(/const cal = [\s\S]*?const VALID_TIERS/, `import catalog from '../models.manifest.json' with { type: 'json' }
          const { cartridges, ...legacy } = structuredClone(catalog)
          function freeze(obj) {
            if (obj && typeof obj === 'object') {
              Object.freeze(obj)
              for (const v of Object.values(obj)) freeze(v)
            }
            return obj
          }
          export const MANIFEST = freeze({
            ...legacy, cartridges: Object.fromEntries(Object.entries(cartridges).filter(([key]) => !/^(light|intent)-/.test(key)))
          })
          const VALID_TIERS`)
      }
      // Preserve WGSL identifiers, operators and the spaces between them.
      if (file === 'webgpu.mjs') {
        web = web.replace(/(\/\* wgsl \*\/ \`)([^\`]*)(\`)/g,
          (_, start, body, end) => start + body.replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').replace(/ *([(){},:;]) */g, '$1') + end)
      }
    }
    const minified = compact && !kitOnly.has(file)
      ? (await terser.minify(web, {
          module: true, ecma: 2022, compress: { passes: 2 }, format: { comments: false }
        })).code + '\n'
      : minifyJs(raw)
    fs.writeFileSync(distPath, minified, 'utf8')

    const check = spawnSync(process.execPath, ['--check', distPath], { encoding: 'utf8' })
    if (check.status !== 0) {
      throw new Error(`Syntax check failed for dist/${file}:\n${check.stderr}`)
    }

    totalRaw += Buffer.byteLength(raw)
    totalMin += Buffer.byteLength(minified)
    if (!quiet) {
      console.log(`built dist/${file} (${Buffer.byteLength(raw)} B -> ${Buffer.byteLength(minified)} B)`)
    }
  }

  if (compact) {
    const source = await import('../src/models.mjs')
    const packed = await import('../dist/models.mjs')
    assert.deepEqual(packed.MANIFEST, source.MANIFEST, 'Packed model metadata diverged from the source catalog')
    // Load the npm module graph. Kit-only training modules link against the
    // complete copies above via the CLI's checksum-verifying import hook.
    const shipped = srcFiles.filter(file => !kitOnly.has(file))
    await Promise.all(shipped.map(file => import('../dist/' + file)))
  }

  if (!quiet) {
    console.log(`dist/ build complete: ${srcFiles.length} modules (${totalRaw} B -> ${totalMin} B)`)
  }
}

await buildDist()

// Ship the same field definitions that power the Playground.
fs.copyFileSync(path.join(ROOT, 'site/data/schemas.mjs'), path.join(DIST_DIR, 'schemas.mjs'))
