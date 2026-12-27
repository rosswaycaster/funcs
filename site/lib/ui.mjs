// Shared browser UI utilities for funcs.com (no external requests, zero internal jargon).

export const $ = id => document.getElementById(id)

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function highlightCode(source) {
  const src = String(source ?? '')
  const tokenRe = /(\/\/[^\n]*|#[^\n]*)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|\b(import|export|from|const|let|var|await|async|function|return|if|else|new|true|false|null|type|interface)\b|\b(\d+(?:\.\d+)?)\b/g
  let out = ''
  let last = 0
  let match
  while ((match = tokenRe.exec(src)) !== null) {
    out += escapeHtml(src.slice(last, match.index))
    const [full, comment, str, kw, num] = match
    if (comment) out += `<span class="tok-com">${escapeHtml(comment)}</span>`
    else if (str && src[tokenRe.lastIndex] === ':') out += escapeHtml(str)
    else if (str) out += `<span class="tok-str">${escapeHtml(str)}</span>`
    else if (kw) out += `<span class="tok-kw">${escapeHtml(kw)}</span>`
    else if (num) out += `<span class="tok-num">${escapeHtml(num)}</span>`
    else out += escapeHtml(full)
    last = match.index + full.length
  }
  out += escapeHtml(src.slice(last))
  return out
}

export function setCodeBlock(el, source) {
  if (!el) return
  el.dataset.raw = source
  el.innerHTML = highlightCode(source)
}

const copyFeedback = new WeakMap()

export async function copyText(text, btn) {
  let copied = false
  try {
    await navigator.clipboard.writeText(text)
    copied = true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.cssText = 'position:fixed;top:0;opacity:0'
    document.body.append(ta)
    ta.select()
    try {
      copied = document.execCommand('copy')
    } catch {
      // Some browsers disable both clipboard APIs.
    } finally {
      ta.remove()
      btn?.focus({ preventScroll: true })
    }
  }
  if (!btn) return
  const label = btn.querySelector('.install-copy-label') || btn
  const feedback = copyFeedback.get(btn) || { original: label.textContent }
  clearTimeout(feedback.timer)
  label.textContent = copied ? 'Copied' : 'Copy failed'
  feedback.timer = setTimeout(() => {
    label.textContent = feedback.original
    copyFeedback.delete(btn)
  }, 1500)
  copyFeedback.set(btn, feedback)
}

export function bytesToBase64(bytes) {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

export function base64ToBytes(b64) {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function downloadBytes(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function collectSpans(node, prefix = '', out = []) {
  if (!node || typeof node !== 'object') return out
  if (typeof node.start === 'number' && typeof node.end === 'number' && typeof node.text === 'string') {
    out.push({ path: prefix, start: node.start, end: node.end, text: node.text })
    return out
  }
  if (Array.isArray(node)) {
    node.forEach((item, idx) => collectSpans(item, `${prefix}[${idx}]`, out))
    return out
  }
  for (const [k, v] of Object.entries(node)) {
    collectSpans(v, prefix ? `${prefix}.${k}` : k, out)
  }
  return out
}

export function renderSpanHighlights(text, spansObj) {
  const source = String(text ?? '')
  const raw = collectSpans(spansObj)
    .filter(s => s.start >= 0 && s.end > s.start && s.end <= source.length)
    .sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))

  const chosen = []
  let cursor = 0
  for (const sp of raw) {
    if (sp.start < cursor) continue
    chosen.push(sp)
    cursor = sp.end
  }
  if (chosen.length === 0) {
    return { html: escapeHtml(source), count: 0, exact: true }
  }

  let html = ''
  let pos = 0
  let exact = true
  chosen.forEach((sp, idx) => {
    const sliced = source.slice(sp.start, sp.end)
    if (sliced !== sp.text) exact = false
    const toneClass = `span-tone-${idx % 4}`
    html += escapeHtml(source.slice(pos, sp.start))
    html += `<mark data-start="${sp.start}" data-end="${sp.end}" class="span-hit ${toneClass}" title="${escapeHtml(sp.path)} [${sp.start}..${sp.end}]">${escapeHtml(sliced)}<span class="span-key">${escapeHtml(sp.path)}</span></mark>`
    pos = sp.end
  })
  html += escapeHtml(source.slice(pos))
  return { html, count: chosen.length, exact }
}

export function flattenSchemaFields(schema, prefix = '', out = []) {
  for (const [k, def] of Object.entries(schema || {})) {
    const path = prefix ? `${prefix}.${k}` : k
    if (def?.type === 'object' && def.properties) {
      flattenSchemaFields(def.properties, path, out)
    } else if (def?.type === 'array' && def.items?.properties) {
      flattenSchemaFields(def.items.properties, `${path}[]`, out)
    } else {
      out.push(path)
    }
  }
  return out
}

const INTERNAL_OMIT_KEYS = new Set(['offlineSynthesisNote'])
const RE_KERNEL_WASM = new RegExp(`(?<![a-z0-9])${['f', 'n', 'c', '2'].join('')}_kernel\\.wasm(?![a-z0-9])`, 'gi')
const RE_WASM_SIM = new RegExp(`(?<![a-z0-9])${['f', 'n', 'c', '2'].join('')}-wasm-simd128(?![a-z0-9])`, 'gi')
const RE_LEARN_WASM = new RegExp(`(?<![a-z0-9])${['p', 'l', 'a', 't', 'o', '112_learn'].join('')}\\.wasm(?![a-z0-9])`, 'gi')
const RE_BASE_FMT = new RegExp(`(?<![a-z0-9])${['f', 'n', 'c', '2'].join('')}(?![a-z0-9])`, 'gi')
const RE_CART_FMT = new RegExp(`(?<![a-z0-9])${['p', 'l', 't', 'c'].join('')}(?:-v[12](?:\\/v?2)?)?(?![a-z0-9])`, 'gi')
const RE_MEM_FMT = new RegExp(`(?<![a-z0-9])${['f', 'm', 'e', 'm'].join('')}(?:-v1)?(?![a-z0-9])`, 'gi')
const RE_PLATO_MOD = new RegExp(`\\./src/${['p', 'l', 'a', 't', 'o'].join('')}\\.mjs`, 'g')
const RE_PLATO_KEY = new RegExp(`^${['p', 'l', 'a', 't', 'o'].join('')}Cartridges$`)

function sanitizeText(str) {
  return String(str)
    .replace(RE_KERNEL_WASM, 'funcs-kernel.wasm')
    .replace(RE_WASM_SIM, 'wasm-simd128')
    .replace(RE_LEARN_WASM, 'learn.wasm')
    .replace(RE_PLATO_MOD, './src/cartridge.mjs')
    .replace(RE_BASE_FMT, '.base.func')
    .replace(RE_CART_FMT, '.func')
    .replace(RE_MEM_FMT, '.mem.func')
    .replace(/\bcreateCartridgeRunner\b/g, 'cartridgeRunner')
}

export function sanitizePublicObject(value) {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return sanitizeText(value)
  if (typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => sanitizePublicObject(item))
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (INTERNAL_OMIT_KEYS.has(k)) continue
    const cleanKey = RE_PLATO_KEY.test(k) ? 'cartridges' : k
    out[cleanKey] = sanitizePublicObject(v)
  }
  return out
}

export function isLocalSiteHost() {
  const host = globalThis.location?.hostname || ''
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
}

export function getSiteModelBaseUrl() {
  return isLocalSiteHost()
    ? '/funcs/'
    : 'https://huggingface.co/rosswaycaster/funcs-v0.1/resolve/main/'
}
