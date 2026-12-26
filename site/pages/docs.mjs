// Docs & Specs controller for funcs.com (/docs).
// Zero initial WASM or model fetches: sync APIs run immediately in the sandbox;
// neural APIs execute lazily only when the user clicks #doc-try-run.

import {
  extract,
  intent,
  configure,
  preload
} from '/dist/index.mjs'
import {
  resolve,
  targets,
  quantities,
  normalizeQuantity,
  split,
  splitClauses,
  direction,
  pipe,
  compose
} from '/dist/core.mjs'
import {
  API_DOCS,
  SYNC_EXTRACT_SCHEMA,
  ITEMS,
  PALETTE_COMMANDS,
  CLI_SNIPPETS,
  SPECS_DATA
} from '/site/data/demos.mjs'
import {
  $,
  escapeHtml,
  setCodeBlock,
  copyText,
  sanitizePublicObject,
  getSiteModelBaseUrl,
  wireInstallCopyButtons
} from '/site/lib/ui.mjs'

configure({ modelBaseUrl: getSiteModelBaseUrl(), backend: 'auto' })

let activeDoc = API_DOCS[0]
let filterQuery = ''
let trySerial = 0

function renderSidebar() {
  const container = $('docs-sidebar-list')
  container.innerHTML = ''
  const q = filterQuery.trim().toLowerCase()

  const filtered = API_DOCS.filter(doc => {
    if (!q) return true
    return (
      doc.name.toLowerCase().includes(q) ||
      doc.category.toLowerCase().includes(q) ||
      doc.tagline.toLowerCase().includes(q)
    )
  })

  if (filtered.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'docs-cat-label'
    empty.textContent = 'No matching exports'
    container.append(empty)
    return
  }

  const byCategory = new Map()
  for (const doc of filtered) {
    if (!byCategory.has(doc.category)) byCategory.set(doc.category, [])
    byCategory.get(doc.category).push(doc)
  }

  for (const [category, docs] of byCategory.entries()) {
    const catEl = document.createElement('div')
    catEl.className = 'docs-cat-label'
    catEl.textContent = category
    container.append(catEl)

    for (const doc of docs) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'doc-nav-btn'
      btn.dataset.fn = doc.id
      btn.textContent = doc.name
      btn.setAttribute('aria-current', String(activeDoc && activeDoc.id === doc.id))
      btn.addEventListener('click', () => selectDoc(doc))
      container.append(btn)
    }
  }
}

async function runDocSandbox(doc, rawInput) {
  const serial = ++trySerial
  const out = $('doc-try-result')
  const val = String(rawInput ?? '').trim()

  if (doc.tryMode === 'lazy') {
    out.textContent = `// Running ${doc.name}() locally in Browser WebGPU / WASM…`
  }

  try {
    let result
    switch (doc.id) {
      case 'extract':
        result = extract(val, SYNC_EXTRACT_SCHEMA)
        break
      case 'intent': {
        const res = await intent(val, PALETTE_COMMANDS, { cartridge: '/cartridges/editor.func' })
        const matched = res.status === 'resolved'
          ? (res.value ?? (Number.isInteger(res.index) ? PALETTE_COMMANDS[res.index]?.label : null))
          : null
        const blocked = res.status === 'unavailable' && Number.isInteger(res.blocked)
          ? PALETTE_COMMANDS[res.blocked]?.label
          : null
        result = {
          status: res.status,
          route: res.route,
          value: matched ?? blocked ?? null,
          id: res.id ?? null,
          index: res.index ?? null,
          blocked: res.blocked ?? null,
          confidence: res.confidence ?? null
        }
        break
      }
      case 'configure': {
        let cfgObj = { modelBaseUrl: getSiteModelBaseUrl(), defaultTier: 'light', backend: 'auto' }
        if (val.startsWith('{')) cfgObj = JSON.parse(val)
        result = configure(cfgObj)
        break
      }
      case 'preload':
        result = { note: 'preload() warms and verifies model weights lazily.' }
        break
      case 'resolve':
        result = resolve(val, ITEMS)
        break
      case 'targets':
        result = targets(val, ITEMS)
        break
      case 'quantities':
        result = quantities(val)
        break
      case 'normalizeQuantity': {
        const kind = /%|percent/i.test(val)
          ? 'percent'
          : /\$|usd|eur|gbp/i.test(val)
            ? 'money'
            : /^\s*[-+]?\d+(?:\.\d+)?\s*$/.test(val)
              ? 'number'
              : 'duration'
        result = normalizeQuantity(val, kind)
        break
      }
      case 'split':
        result = split(val)
        break
      case 'splitClauses':
        result = splitClauses(val)
        break
      case 'direction':
        result = direction(val)
        break
      case 'pipe': {
        const fn = pipe(
          text => targets(text, ITEMS),
          res => ({ ...res, count: Array.isArray(res.ids) ? res.ids.length : 0, piped: true })
        )
        result = fn(val)
        break
      }
      case 'compose': {
        const fn = compose(
          res => ({ ...res, composed: true }),
          text => resolve(text, ITEMS)
        )
        result = fn(val)
        break
      }
      default:
        result = { note: 'No interactive runner for this export.' }
    }

    if (serial !== trySerial) return
    out.textContent = JSON.stringify(sanitizePublicObject(result), null, 2)
  } catch (err) {
    if (serial !== trySerial) return
    out.textContent = `Error: ${err.message}`
  }
}

function selectDoc(doc) {
  activeDoc = doc
  for (const btn of document.querySelectorAll('#docs-sidebar-list .doc-nav-btn')) {
    btn.setAttribute('aria-current', String(btn.dataset.fn === doc.id))
  }

  $('doc-title').textContent = doc.name
  $('doc-badge').textContent = doc.badge
  $('doc-tagline').textContent = doc.tagline
  setCodeBlock($('doc-sig'), doc.signature)
  setCodeBlock($('doc-example'), doc.example)

  const tbody = $('doc-options-tbody')
  tbody.innerHTML = ''
  for (const [key, typeStr, desc] of doc.options || []) {
    const tr = document.createElement('tr')
    tr.innerHTML = `<td><code>${escapeHtml(key)}</code></td><td><code>${escapeHtml(typeStr)}</code> — ${escapeHtml(desc)}</td>`
    tbody.append(tr)
  }

  const tryBox = $('doc-try-box')
  const modePill = $('doc-try-mode-pill')
  if (doc.tryMode === 'none' || !doc.sampleInput) {
    tryBox.hidden = true
    return
  }

  tryBox.hidden = false
  $('doc-try-input').value = doc.sampleInput
  if (doc.tryMode === 'sync') {
    modePill.textContent = 'Sync JS'
    modePill.dataset.tone = 'ok'
    runDocSandbox(doc, doc.sampleInput)
  } else {
    modePill.textContent = 'Lazy AI · click Run'
    delete modePill.dataset.tone
    $('doc-try-result').textContent = `// Click "Run" to execute ${doc.name}() locally in Browser WebGPU / WASM.`
  }
}

function initCliAndSpecs() {
  setCodeBlock($('cli-pull-code'), CLI_SNIPPETS.pullAndVerify)
  setCodeBlock($('cli-config-code'), CLI_SNIPPETS.configureAndPreload)

  $('cli-pull-copy')?.addEventListener('click', () => {
    copyText(CLI_SNIPPETS.pullAndVerify, $('cli-pull-copy'))
  })
  $('cli-config-copy')?.addEventListener('click', () => {
    copyText(CLI_SNIPPETS.configureAndPreload, $('cli-config-copy'))
  })

  const footprintBody = $('specs-footprint-tbody')
  footprintBody.innerHTML = ''
  for (const [label, val] of SPECS_DATA.footprint) {
    const tr = document.createElement('tr')
    tr.innerHTML = `<td>${escapeHtml(label)}</td><td>${escapeHtml(val)}</td>`
    footprintBody.append(tr)
  }

  const goodUl = $('specs-good-fit')
  goodUl.innerHTML = ''
  for (const item of SPECS_DATA.goodFit) {
    const li = document.createElement('li')
    li.textContent = item
    goodUl.append(li)
  }

  const escUl = $('specs-escalate')
  escUl.innerHTML = ''
  for (const item of SPECS_DATA.escalateToLlm) {
    const li = document.createElement('li')
    li.textContent = item
    escUl.append(li)
  }
}

function boot() {
  wireInstallCopyButtons()

  $('docs-search').addEventListener('input', e => {
    filterQuery = e.target.value
    renderSidebar()
  })

  $('doc-copy').addEventListener('click', () => {
    copyText(activeDoc?.example || '', $('doc-copy'))
  })

  $('doc-try-run').addEventListener('click', () => {
    if (!activeDoc) return
    runDocSandbox(activeDoc, $('doc-try-input').value)
  })
  $('doc-try-input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && activeDoc) {
      runDocSandbox(activeDoc, $('doc-try-input').value)
    }
  })

  renderSidebar()
  selectDoc(API_DOCS[0])
  initCliAndSpecs()
}

boot()
