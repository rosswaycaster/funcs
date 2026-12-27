// Interactive Playground controller for funcs.com (/playground).
// Zero initial WASM/model fetches: boots synchronously in pure JS and loads weights lazily
// only when the user triggers a neural mode (zeroshot, cartridge, intent).

import {
  extract,
  intent,
  configure
} from '/dist/index.mjs'
import {
  SYNC_EXTRACT_SCHEMA,
  SYNC_EXTRACT_PRESETS,
  CARTRIDGE_DOMAINS,
  PALETTE_COMMANDS,
  INTENT_PRESETS
} from '/site/data/demos.mjs'
import {
  $,
  escapeHtml,
  setCodeBlock,
  copyText,
  renderSpanHighlights,
  flattenSchemaFields,
  bytesToBase64,
  base64ToBytes,
  downloadBytes,
  sanitizePublicObject,
  getSiteModelBaseUrl,
  wireInstallCopyButtons
} from '/site/lib/ui.mjs'

configure({ modelBaseUrl: getSiteModelBaseUrl(), backend: 'auto' })

const VALID_TABS = new Set(['extract', 'intent'])
const CMDK_STORAGE_KEY = 'funcs:v01:cmdk_mem_b64'

let activeTab = 'extract'

// Extract state
let extEngine = 'sync' // 'sync' | 'zeroshot' | 'cartridge'
let extDomain = CARTRIDGE_DOMAINS[0]
const extInstances = new Map()
let extSerial = 0

// Intent state
let cmdkInstance = null
let cmdkTau = 0
let cmdkSerial = 0

function markRuntimeLoaded(label) {
  const pill = $('runtime-pill')
  const txt = $('runtime-pill-text')
  if (pill) pill.dataset.wasm = 'loaded'
  if (txt) txt.textContent = label
}

function tabFromHash() {
  const raw = String(window.location.hash || '').replace(/^#/, '').toLowerCase()
  return VALID_TABS.has(raw) ? raw : 'extract'
}

function setActiveTab(tab, updateHash = true) {
  activeTab = VALID_TABS.has(tab) ? tab : 'extract'
  for (const btn of document.querySelectorAll('[data-pg-tab]')) {
    btn.setAttribute('aria-selected', String(btn.dataset.pgTab === activeTab))
  }
  $('pane-extract').hidden = activeTab !== 'extract'
  $('pane-intent').hidden = activeTab !== 'intent'

  if (updateHash && window.location.hash !== `#${activeTab}`) {
    history.replaceState(null, '', `#${activeTab}`)
  }
}

// =========================================================================
// PANE 1: EXTRACT
// =========================================================================
function updateExtractCode() {
  const text = ($('ext-input')?.value || '').trim()
  let code
  if (extEngine === 'sync') {
    code = `import { extract } from '@rosswaycaster/funcs'

const result = extract(${JSON.stringify(text)}, {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD', required: true },
  timeout: { type: 'duration', unit: 's' },
  dueDate: { type: 'date', required: true },
  priority: { type: 'enum', values: ['low', 'medium', 'high'] }
})

console.log(result.status, result.fields, result.spans)`
  } else if (extEngine === 'zeroshot') {
    code = `import { extract } from '@rosswaycaster/funcs'

const result = await extract.async(${JSON.stringify(text)}, ${extDomain.id}Schema, {
  tier: 'light' // 8.3 MB gz base encoder
})

console.log(result.status, result.fields, result.spans)`
  } else {
    code = `import { extract } from '@rosswaycaster/funcs'

const extractor = await extract.create(${extDomain.id}Schema, {
  tier: 'light',
  cartridge: ${JSON.stringify(extDomain.url)} // ${extDomain.sizeLabel} specialized adapter
})

const result = await extractor.run(${JSON.stringify(text)})
console.log(result.status, result.fields, result.spans)`
  }
  setCodeBlock($('ext-code'), code)
}

function populateExtractPresets() {
  const box = $('ext-presets')
  box.innerHTML = ''
  const presets = extEngine === 'sync' ? SYNC_EXTRACT_PRESETS : extDomain.presets
  presets.forEach((p, idx) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'preset-chip' + (idx === 0 ? ' is-active' : '')
    btn.textContent = p.label
    btn.addEventListener('click', () => {
      for (const b of box.querySelectorAll('.preset-chip')) b.classList.remove('is-active')
      btn.classList.add('is-active')
      $('ext-input').value = p.text
      runExtract()
    })
    box.append(btn)
  })
  $('ext-input').value = presets[0].text
}

function populateExtractTeachFields() {
  const fields = flattenSchemaFields(extDomain.schema)
  const targetSel = $('ext-learn-field')
  const notSel = $('ext-learn-not')
  targetSel.innerHTML = ''
  notSel.innerHTML = '<option value="">None</option>'
  for (const f of fields) {
    const o1 = document.createElement('option')
    o1.value = f
    o1.textContent = f
    targetSel.append(o1)
    const o2 = document.createElement('option')
    o2.value = f
    o2.textContent = f
    notSel.append(o2)
  }
  targetSel.value = extDomain.learnDefault.field
  notSel.value = extDomain.learnDefault.notField
  $('ext-learn-span').value = extDomain.learnDefault.span
}

async function getCartridgeExtractor(domain) {
  const key = `cartridge:${domain.id}`
  if (extInstances.has(key)) return extInstances.get(key)
  const inst = await extract.create(domain.schema, {
    tier: 'light',
    cartridge: domain.url
  })
  extInstances.set(key, inst)
  return inst
}

function renderExtractResult(text, res, ms, modeLabel, isNeural, backendName = null) {
  const hl = renderSpanHighlights(text, res.spans)
  const sliceEl = $('ext-slice-check')
  const statusPill = $('ext-status-pill')
  const banner = $('ext-banner')

  $('ext-spans').innerHTML = hl.html
  if (!hl.exact) {
    sliceEl.textContent = 'Span mismatch'
    sliceEl.dataset.tone = 'warn'
  } else {
    sliceEl.textContent = 'UTF-16 verified'
    sliceEl.dataset.tone = 'ok'
  }

  statusPill.textContent = res.status
  statusPill.dataset.tone = res.status === 'resolved' ? 'ok' : 'warn'

  const payload = sanitizePublicObject({
    status: res.status,
    fields: res.fields,
    issues: res.issues?.slice(0, 4) || []
  })
  $('ext-json').textContent = JSON.stringify(payload, null, 2)

  banner.dataset.kind = res.status === 'resolved' ? 'ok' : 'warn'
  if (!isNeural) {
    banner.textContent = res.status === 'resolved'
      ? `Extracted ${Object.keys(res.fields || {}).length} fields synchronously in ${ms} ms (0 MB downloaded).`
      : `Status "${res.status}" (${ms} ms) — withheld ambiguous or negated fields instead of guessing.`
  } else {
    banner.textContent = `${modeLabel} ran locally in ${ms} ms — status "${res.status}" with ${hl.count} verified character span${hl.count === 1 ? '' : 's'}.`
    const backendLabel = backendName === 'webgpu' ? 'WebGPU' : 'WASM'
    markRuntimeLoaded(`${backendLabel} · ${ms} ms`)
  }
  updateExtractCode()
}

async function runExtract() {
  const serial = ++extSerial
  const text = $('ext-input').value
  const banner = $('ext-banner')

  if (extEngine === 'sync') {
    const t0 = performance.now()
    const res = extract(text, SYNC_EXTRACT_SCHEMA)
    const ms = (performance.now() - t0).toFixed(2)
    renderExtractResult(text, res, ms, 'Sync Tier 0', false)
    return
  }

  banner.dataset.kind = 'info'
  banner.textContent = extEngine === 'cartridge'
    ? `Loading local runtime + ${extDomain.file} (${extDomain.sizeLabel})…`
    : 'Loading local light.base.func (8.3 MB gz)…'

  try {
    let res
    let ms
    if (extEngine === 'zeroshot') {
      const t0 = performance.now()
      res = await extract.async(text, extDomain.schema, { tier: 'light' })
      ms = (performance.now() - t0).toFixed(1)
      if (serial !== extSerial) return
      renderExtractResult(text, res, ms, 'light.base.func (zero-shot)', true, res.backend)
    } else {
      const inst = await getCartridgeExtractor(extDomain)
      if (serial !== extSerial) return
      const t0 = performance.now()
      res = await inst.run(text)
      ms = (performance.now() - t0).toFixed(1)
      if (serial !== extSerial) return
      renderExtractResult(text, res, ms, `${extDomain.file} (${extDomain.sizeLabel})`, true, res.backend || inst.backend)
    }
  } catch (err) {
    if (serial !== extSerial) return
    banner.dataset.kind = 'warn'
    banner.textContent = `Could not run extraction: ${err.message}`
  }
}

function setExtractEngineUI(nextEngine) {
  extEngine = nextEngine
  for (const b of document.querySelectorAll('[data-ext-engine]')) {
    b.setAttribute('aria-pressed', String(b.dataset.extEngine === extEngine))
  }
  const isNeural = extEngine !== 'sync'
  $('ext-domain-wrap').hidden = !isNeural
  $('ext-teach-drawer').hidden = extEngine !== 'cartridge'
}

function initExtractPane() {
  for (const btn of document.querySelectorAll('[data-ext-engine]')) {
    btn.addEventListener('click', () => {
      setExtractEngineUI(btn.dataset.extEngine)
      populateExtractPresets()
      if (extEngine !== 'sync') populateExtractTeachFields()
      runExtract()
    })
  }

  for (const btn of document.querySelectorAll('[data-ext-domain]')) {
    btn.addEventListener('click', () => {
      extDomain = CARTRIDGE_DOMAINS.find(d => d.id === btn.dataset.extDomain) || CARTRIDGE_DOMAINS[0]
      for (const b of document.querySelectorAll('[data-ext-domain]')) {
        b.setAttribute('aria-pressed', String(b === btn))
      }
      populateExtractPresets()
      populateExtractTeachFields()
      runExtract()
    })
  }

  $('ext-run').addEventListener('click', () => runExtract())
  $('ext-code-copy').addEventListener('click', () => {
    copyText($('ext-code').dataset.raw || '', $('ext-code-copy'))
  })

  $('ext-learn-run').addEventListener('click', async () => {
    const field = $('ext-learn-field').value
    const span = $('ext-learn-span').value.trim()
    const notField = $('ext-learn-not').value || undefined
    if (!span) return
    const msg = $('ext-learn-status')
    msg.textContent = 'Teaching locally…'

    if (extEngine !== 'cartridge') {
      setExtractEngineUI('cartridge')
      populateExtractTeachFields()
    }

    try {
      const inst = await getCartridgeExtractor(extDomain)
      const t0 = performance.now()
      await inst.learn($('ext-input').value, { field, span, notField })
      const us = ((performance.now() - t0) * 1000).toFixed(0)
      const memBytes = inst.exportMemory()
      $('ext-mem-badge').textContent = `${(memBytes.byteLength / 1024).toFixed(1)} KB / 16 KB`
      $('ext-mem-badge').dataset.tone = 'ok'
      msg.textContent = `Learned "${span}" → ${field} in ${us} µs.`
      await runExtract()
    } catch (err) {
      msg.textContent = `Error: ${err.message}`
    }
  })

  $('ext-mem-dl').addEventListener('click', async () => {
    const inst = await getCartridgeExtractor(extDomain)
    downloadBytes(inst.exportMemory(), `${extDomain.id}.mem.func`)
  })

  $('ext-mem-reset').addEventListener('click', async () => {
    const key = `cartridge:${extDomain.id}`
    const inst = extInstances.get(key)
    if (inst) {
      inst.resetMemory()
    }
    $('ext-mem-badge').textContent = '0 B / 16 KB'
    delete $('ext-mem-badge').dataset.tone
    $('ext-learn-status').textContent = 'Memory cleared.'
    if (extEngine === 'cartridge') {
      await runExtract()
    }
  })

  populateExtractPresets()
  populateExtractTeachFields()
  runExtract()
}

// =========================================================================
// PANE 2: INTENT (⌘K COMMAND PALETTE + .learn() MEMORY)
// =========================================================================
function updateIntentCode() {
  const query = ($('cmdk-input')?.value || '').trim()
  const tauLine = cmdkTau > 0 ? `,\n  escalateBelow: ${cmdkTau}` : ''
  const code = `import { intent } from '@rosswaycaster/funcs'

const palette = await intent.create(commands, {
  cartridge: '/cartridges/editor.func'${tauLine}
})

const match = await palette.run(${JSON.stringify(query)})
// Teach custom user slang locally in ~19 µs:
await palette.learn('nuke this frame', 'delete_selection')
const memBytes = palette.exportMemory() // <= 16 KB .mem.func`
  setCodeBlock($('cmdk-code'), code)
}

function renderPaletteList(selectedLabel = null, blockedLabel = null) {
  const ul = $('cmdk-list')
  ul.innerHTML = ''
  for (const cmd of PALETTE_COMMANDS) {
    const li = document.createElement('li')
    li.className = 'cmdk-item'
    if (cmd.disabled) li.classList.add('is-disabled')
    if (selectedLabel && cmd.label === selectedLabel) li.classList.add('is-selected')
    if (blockedLabel && cmd.label === blockedLabel) li.classList.add('is-blocked')

    const left = document.createElement('span')
    left.textContent = cmd.label
    const right = document.createElement('span')
    right.className = 'cmdk-tag'
    right.textContent = cmd.disabled ? 'Disabled' : (cmd.shortcut || 'Action')
    li.append(left, right)
    ul.append(li)
  }
}

function updateLearnStorageBadge() {
  const b64 = localStorage.getItem(CMDK_STORAGE_KEY)
  const badge = $('learn-storage-badge')
  if (!b64) {
    badge.textContent = '0 B / 16 KB'
    delete badge.dataset.tone
    return
  }
  const kb = (base64ToBytes(b64).byteLength / 1024).toFixed(1)
  badge.textContent = `${kb} KB / 16 KB`
  badge.dataset.tone = 'ok'
}

async function getCmdkInstance() {
  if (cmdkInstance) return cmdkInstance
  const saved = localStorage.getItem(CMDK_STORAGE_KEY)
  const opts = { cartridge: '/cartridges/editor.func' }
  if (saved) opts.memory = base64ToBytes(saved)
  cmdkInstance = await intent.create(PALETTE_COMMANDS, opts)
  return cmdkInstance
}

async function runCmdk(overrideText = null) {
  const serial = ++cmdkSerial
  const query = (overrideText ?? $('cmdk-input').value).trim()
  if (!query) return
  const footer = $('cmdk-footer')
  footer.textContent = 'Loading intent.base.func + editor.func locally…'

  try {
    const inst = await getCmdkInstance()
    if (serial !== cmdkSerial) return
    const t0 = performance.now()
    const res = await inst.run(query, { escalateBelow: cmdkTau || undefined })
    if (serial !== cmdkSerial) return
    const ms = (performance.now() - t0).toFixed(1)
    markRuntimeLoaded(`WASM · ${ms} ms`)

    const matchedLabel = res.status === 'resolved'
      ? (res.value ?? (Number.isInteger(res.index) ? PALETTE_COMMANDS[res.index]?.label : null))
      : null
    const blockedLabel = res.status === 'unavailable' && Number.isInteger(res.blocked)
      ? PALETTE_COMMANDS[res.blocked]?.label
      : null
    const conf = typeof res.confidence === 'number' ? ` (${Math.round(res.confidence * 100)}%)` : ''

    if (res.status === 'escalate' || res.route === 'escalate') {
      renderPaletteList(null, null)
      footer.innerHTML = `<strong>Escalated</strong>${conf} in ${ms} ms — confidence below <code>${cmdkTau}</code>; hand off to picker or cloud LLM.`
    } else if (res.status === 'unavailable' || blockedLabel) {
      renderPaletteList(null, blockedLabel)
      footer.innerHTML = `<strong>Blocked disabled command:</strong> ${escapeHtml(blockedLabel || 'Unavailable')} (${ms} ms).`
    } else if (res.status === 'resolved' && matchedLabel) {
      renderPaletteList(matchedLabel, null)
      footer.innerHTML = `<strong>Matched:</strong> ${escapeHtml(matchedLabel)}${conf} in ${ms} ms.`
    } else {
      renderPaletteList(null, null)
      footer.innerHTML = `<strong>No action taken</strong> (${escapeHtml(res.status)}, ${ms} ms) — ${escapeHtml(res.question || res.issues?.[0]?.reason || 'ambiguous or negated input')}.`
    }
    updateIntentCode()
  } catch (err) {
    if (serial !== cmdkSerial) return
    footer.textContent = `Error: ${err.message}`
  }
}

function initIntentPane() {
  renderPaletteList()
  updateLearnStorageBadge()
  updateIntentCode()

  const presetsBox = $('cmdk-presets')
  INTENT_PRESETS.forEach((p, idx) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'preset-chip' + (idx === 0 ? ' is-active' : '')
    btn.textContent = p.label
    btn.addEventListener('click', () => {
      for (const b of presetsBox.querySelectorAll('.preset-chip')) b.classList.remove('is-active')
      btn.classList.add('is-active')
      $('cmdk-input').value = p.q
      runCmdk(p.q)
    })
    presetsBox.append(btn)
  })

  const targetSel = $('learn-target')
  for (const cmd of PALETTE_COMMANDS.filter(c => !c.disabled)) {
    const opt = document.createElement('option')
    opt.value = cmd.id
    opt.textContent = cmd.label
    targetSel.append(opt)
  }
  targetSel.value = 'delete_selection'

  $('cmdk-run').addEventListener('click', () => runCmdk())
  $('cmdk-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') runCmdk()
  })
  $('cmdk-code-copy').addEventListener('click', () => {
    copyText($('cmdk-code').dataset.raw || '', $('cmdk-code-copy'))
  })

  for (const btn of document.querySelectorAll('#cmdk-tau-group button[data-tau]')) {
    btn.addEventListener('click', () => {
      cmdkTau = Number(btn.dataset.tau)
      $('cmdk-tau-label').textContent = cmdkTau > 0 ? String(cmdkTau) : 'Off'
      for (const b of document.querySelectorAll('#cmdk-tau-group button[data-tau]')) {
        b.setAttribute('aria-pressed', String(b === btn))
      }
      runCmdk()
    })
  }

  $('learn-teach').addEventListener('click', async () => {
    const phrase = $('learn-phrase').value.trim()
    const targetId = targetSel.value
    const targetCmd = PALETTE_COMMANDS.find(c => c.id === targetId)
    if (!phrase || !targetCmd) return
    const statusEl = $('learn-status')
    statusEl.textContent = 'Teaching locally…'
    try {
      const inst = await getCmdkInstance()
      const t0 = performance.now()
      await inst.learn(phrase, targetId)
      const us = ((performance.now() - t0) * 1000).toFixed(0)
      const memBytes = inst.exportMemory()
      localStorage.setItem(CMDK_STORAGE_KEY, bytesToBase64(memBytes))
      updateLearnStorageBadge()
      statusEl.textContent = `Taught "${phrase}" → ${targetCmd.label} in ${us} µs. Saved locally.`
      $('cmdk-input').value = phrase
      await runCmdk(phrase)
    } catch (err) {
      statusEl.textContent = `Error: ${err.message}`
    }
  })

  $('learn-recall').addEventListener('click', () => {
    const phrase = $('learn-phrase').value.trim()
    if (!phrase) return
    $('cmdk-input').value = phrase
    runCmdk(phrase)
  })

  $('learn-mem-dl').addEventListener('click', async () => {
    const inst = await getCmdkInstance()
    downloadBytes(inst.exportMemory(), 'editor.mem.func')
  })

  $('learn-reset').addEventListener('click', () => {
    localStorage.removeItem(CMDK_STORAGE_KEY)
    if (cmdkInstance) cmdkInstance.resetMemory()
    updateLearnStorageBadge()
    $('learn-status').textContent = 'Memory cleared.'
  })
}

// =========================================================================
// BOOT
// =========================================================================
function boot() {
  wireInstallCopyButtons()

  for (const btn of document.querySelectorAll('[data-pg-tab]')) {
    btn.addEventListener('click', () => setActiveTab(btn.dataset.pgTab, true))
  }

  window.addEventListener('hashchange', () => {
    setActiveTab(tabFromHash(), false)
  })

  initExtractPane()
  initIntentPane()

  setActiveTab(tabFromHash(), false)
}

boot()
