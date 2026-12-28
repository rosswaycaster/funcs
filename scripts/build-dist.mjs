#!/usr/bin/env node
// Zero-dependency ESM dist builder for Funcs.
// Reads clean human-readable src/*.mjs, strips comments and unnecessary whitespace
// with a lexical scanner that preserves strings, template literals, regex literals,
// and ASI newline boundaries, writes dist/*.mjs, and validates every output with `node --check`.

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
  const terser = process.argv.includes('--compact') ? await import('terser') : null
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

  // Build the Node CLI separately from the browser-safe runtime.
  const cli = path.join(ROOT, 'bin')
  fs.mkdirSync(path.join(cli, 'dist'), { recursive: true })
  for (const name of ['main.mjs', 'train.mjs']) {
    const source = fs.readFileSync(path.join(cli, 'src', name), 'utf8')
    const code = terser ? (await terser.minify(source, { module: true, ecma: 2022 })).code : source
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
    const minified = terser
      ? (await terser.minify(raw, { module: true, ecma: 2022 })).code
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

  if (!quiet) {
    console.log(`dist/ build complete: ${srcFiles.length} modules (${totalRaw} B -> ${totalMin} B)`)
  }
}

await buildDist()

// Ship the same field definitions that power the Playground.
fs.copyFileSync(path.join(ROOT, 'site/data/schemas.mjs'), path.join(DIST_DIR, 'schemas.mjs'))
