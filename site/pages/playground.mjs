// Interactive Playground controller for funcs.com (/playground).
// Zero initial WASM/model fetches: boots synchronously in pure JS and loads weights lazily
// only when the user triggers a neural mode (zeroshot, cartridge, intent).

import {
  extract,
  intent,
  configure
} from '/dist/index.mjs'
import {
  extractExample, intentExample,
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
  getSiteModelBaseUrl
} from '/site/lib/ui.mjs'

configure({ modelBaseUrl: getSiteModelBaseUrl(), backend: 'auto' })

const VALID_TABS = new Set(['extract', 'intent'])
const CMDK_STORAGE_KEY = 'funcs:v01:cmdk_mem_b64'

let activeTab = 'extract'

// Extract state
let extEngine = 'sync' // 'sync' | 'zeroshot' | 'cartridge'
let extDomain = CARTRIDGE_DOMAINS[0]
const extInstances = new Map()
const learnedSizes = new Map()
let extSerial = 0

// Intent state
let cmdkInstance = null
let cmdkTau = 0
let cmdkSerial = 0

function markRuntimeLoaded() {
  $('runtime-pill').dataset.wasm = 'loaded'
  $('runtime-pill-text').textContent = 'Model loaded'
}

function tabFromHash() {
  if (window.location.hash === '#top') return activeTab
  const raw = String(window.location.hash || '').replace(/^#/, '').toLowerCase()
  return VALID_TABS.has(raw) ? raw : 'extract'
}

function setActiveTab(tab, updateHash = true) {
  activeTab = VALID_TABS.has(tab) ? tab : 'extract'
  for (const btn of document.querySelectorAll('[data-pg-tab]')) {
    btn.tabIndex = btn.dataset.pgTab === activeTab ? 0 : -1
    btn.setAttribute('aria-selected', String(btn.dataset.pgTab === activeTab))
  }
  $('pane-extract').hidden = activeTab !== 'extract'
  $('pane-intent').hidden = activeTab !== 'intent'

  for (const id of ['ext-code', 'ext-code-copy']) $(id).hidden = activeTab !== 'extract'
  for (const id of ['cmdk-code', 'cmdk-code-copy']) $(id).hidden = activeTab !== 'intent'
  $('pg-filename').textContent = `${activeTab}.js`
  $('pg-docs').href = `/docs?fn=${activeTab}`

  if (updateHash && window.location.hash !== `#${activeTab}`) {
    history.replaceState(null, '', `#${activeTab}`)
  }
}

// =========================================================================
// PANE 1: EXTRACT
// =========================================================================
function updateExtractCode() {
  let code
  if (extEngine === 'sync') {
    code = extractExample($('ext-input').value, SYNC_EXTRACT_SCHEMA)
  } else {
    const text = JSON.stringify($('ext-input').value)
    const run = extEngine === 'zeroshot'
      ? "const result = await extract.async(text, schema, { tier: 'light' })"
      : `// Serve ${extDomain.file} at ${extDomain.url}
const extractor = await extract.create(schema, {
  tier: 'light',
  cartridge: '${extDomain.url}'
})
const result = await extractor.run(text)`
    const schema = JSON.stringify(extDomain.schema, null, 2)
      .replace(/^([ ]*)"(\w+)":/gm, '$1$2:')
    code = `import { extract } from '@rosswaycaster/funcs'

const text = ${text}
const schema = getSchema()
${run}

console.log(result.status, result.fields, result.spans)

function getSchema() {
  return ${schema.replaceAll('\n', '\n  ')}
}`
  }
  setCodeBlock($('ext-code'), code)
}

// Keep custom text when comparing the same schema with different engines.
const drafts = new Map()
function populateExtractPresets() {
  const key = extEngine === 'sync' ? 'sync' : extDomain.id
  const presets = extEngine === 'sync' ? SYNC_EXTRACT_PRESETS : extDomain.presets
  const select = $('ext-presets')
  const custom = new Option('Custom text', '')
  custom.disabled = true
  select.replaceChildren(custom, ...presets.map(p => new Option(p.label.replace(/ \(.*\)$/, ''), p.text)))
  const draft = drafts.get(key) ?? presets[0].text
  $('ext-input').value = draft
  select.value = presets.some(p => p.text === draft) ? draft : ''
  select.onchange = () => {
    $('ext-input').value = select.value
    runExtract()
  }
}

function populateExtractTeachFields() {
  $('ext-mem-badge').textContent = learnedSizes.get(extDomain.id) || '0 B / 16 KB'
  $('ext-learn-status').textContent = ''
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

function getCartridgeExtractor(domain) {
  if (!extInstances.has(domain.id)) {
    const pending = extract.create(domain.schema, {
      tier: 'light',
      cartridge: domain.url
    }).catch(error => {
      extInstances.delete(domain.id)
      throw error
    })
    extInstances.set(domain.id, pending)
  }
  return extInstances.get(domain.id)
}

function clearExtraction(message, kind = 'info') {
  $('ext-spans').textContent = ''
  $('ext-slice-check').textContent = ''
  $('ext-status-pill').textContent = ''
  $('ext-json').textContent = message
  $('ext-json-copy').disabled = true
  $('ext-banner').textContent = message
  $('ext-banner').dataset.kind = kind
}

function renderExtractResult(text, res, ms, backend) {
  const hl = renderSpanHighlights(text, res.spans)
  $('ext-spans').innerHTML = hl.html
  for (const mark of $('ext-spans').querySelectorAll('mark')) {
    const { start, end } = mark.dataset
    const button = document.createElement('button')
    button.type = 'button'
    mark.title = `Select ${mark.title} in input`
    button.setAttribute('aria-label', mark.title)
    button.append(...mark.childNodes)
    button.addEventListener('click', () => {
      const input = $('ext-input')
      input.focus()
      input.setSelectionRange(Number(start), Number(end))
    })
    mark.append(button)
  }
  $('ext-slice-check').textContent = !hl.count ? 'No matches' : hl.exact ? 'UTF-16 verified' : 'Span mismatch'
  $('ext-status-pill').textContent = res.status
  $('ext-status-pill').dataset.tone = res.status === 'resolved' ? 'ok' : 'warn'

  const payload = {
    status: res.status,
    fields: res.fields,
    issues: res.issues || []
  }
  setCodeBlock($('ext-json'), JSON.stringify(payload, null, 2))
  $('ext-json-copy').disabled = false
  $('ext-json').scrollTop = 0
  $('ext-banner').dataset.kind = 'ok'
  const fields = Object.keys(res.fields || {}).length
  $('ext-banner').textContent = `${fields} field${fields === 1 ? '' : 's'} · ${backend} · ${ms} ms`
}

async function runExtract() {
  const serial = ++extSerial
  const text = $('ext-input').value
  drafts.set(extEngine === 'sync' ? 'sync' : extDomain.id, text)
  updateExtractCode()
  $('ext-run').disabled = !text.trim()
  if (!text.trim()) return clearExtraction('Enter some text to extract fields.')
  if (extEngine === 'sync') {
    const t0 = performance.now()
    const res = extract(text, SYNC_EXTRACT_SCHEMA)
    renderExtractResult(text, res, (performance.now() - t0).toFixed(2), 'JavaScript')
    return
  }

  clearExtraction('Running locally…')
  try {
    const t0 = performance.now()
    const inst = extEngine === 'cartridge' ? await getCartridgeExtractor(extDomain) : null
    if (serial !== extSerial) return
    const res = inst
      ? await inst.run(text)
      : await extract.async(text, extDomain.schema, { tier: 'light' })
    if (serial !== extSerial) return
    const ms = (performance.now() - t0).toFixed(1)
    const backend = (res.backend || inst?.backend) === 'webgpu' ? 'WebGPU' : 'WASM'
    markRuntimeLoaded()
    renderExtractResult(text, res, ms, backend)
  } catch (err) {
    if (serial === extSerial) clearExtraction(`Extraction failed. ${sanitizePublicObject(err.message)}`, 'warn')
  }
}

function setExtractEngineUI(nextEngine) {
  extEngine = nextEngine
  for (const b of document.querySelectorAll('[data-ext-engine]')) {
    b.setAttribute('aria-pressed', String(b.dataset.extEngine === extEngine))
  }
  const isNeural = extEngine !== 'sync'
  $('ext-cost').textContent = isNeural
    ? extEngine === 'cartridge' ? `8.3 MB + ${extDomain.sizeLabel}` : '8.3 MB model'
    : 'AI modes load an 8.3 MB model on first use.'
  $('ext-run').hidden = !isNeural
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
      setExtractEngineUI(extEngine)
      populateExtractPresets()
      populateExtractTeachFields()
      runExtract()
    })
  }

  $('ext-input').addEventListener('input', () => {
    const text = $('ext-input').value
    const select = $('ext-presets')
    select.value = Array.from(select.options).some(o => o.value === text) ? text : ''
    if (extEngine === 'sync' || !text.trim()) return runExtract()
    extSerial++
    drafts.set(extDomain.id, text)
    updateExtractCode()
    $('ext-run').disabled = false
    clearExtraction('Select Extract to update the result.')
  })
  $('ext-json-copy').addEventListener('click', () => {
    copyText($('ext-json').textContent, $('ext-json-copy'))
  })
  $('ext-run').addEventListener('click', () => runExtract())
  $('ext-code-copy').addEventListener('click', () => {
    copyText($('ext-code').dataset.raw || '', $('ext-code-copy'))
  })

  $('ext-learn-run').addEventListener('click', async () => {
    const field = $('ext-learn-field').value
    const span = $('ext-learn-span').value.trim()
    const notField = $('ext-learn-not').value || undefined
    const msg = $('ext-learn-status')
    if (!span || !$('ext-input').value.includes(span)) {
      msg.textContent = 'Choose an exact phrase from the input.'
      return
    }
    if (field === notField) {
      msg.textContent = 'Choose a different field to exclude.'
      return
    }
    const domain = extDomain
    msg.textContent = 'Teaching locally…'

    try {
      const inst = await getCartridgeExtractor(domain)
      const t0 = performance.now()
      await inst.learn($('ext-input').value, { field, span, notField })
      const us = ((performance.now() - t0) * 1000).toFixed(0)
      const memBytes = inst.exportMemory()
      learnedSizes.set(domain.id, `${(memBytes.byteLength / 1024).toFixed(1)} KB`)
      if (domain !== extDomain) return
      $('ext-mem-badge').textContent = learnedSizes.get(domain.id)
      msg.textContent = `Learned "${span}" → ${field} in ${us} µs.`
      await runExtract()
    } catch (err) {
      msg.textContent = `Error: ${sanitizePublicObject(err.message)}`
    }
  })

  $('ext-mem-dl').addEventListener('click', async () => {
    const domain = extDomain
    try {
      const inst = await getCartridgeExtractor(domain)
      downloadBytes(inst.exportMemory(), `${domain.id}.mem.func`)
    } catch (err) {
      $('ext-learn-status').textContent = sanitizePublicObject(err.message)
    }
  })

  $('ext-mem-reset').addEventListener('click', async () => {
    const domain = extDomain
    const inst = await extInstances.get(domain.id)?.catch(() => null)
    inst?.resetMemory()
    learnedSizes.delete(domain.id)
    if (domain !== extDomain) return
    $('ext-mem-badge').textContent = '0 B / 16 KB'
    $('ext-learn-status').textContent = 'Memory cleared.'
    if (extEngine === 'cartridge') {
      await runExtract()
    }
  })

  setExtractEngineUI('sync')
  populateExtractPresets()
  populateExtractTeachFields()
  runExtract()
}

// =========================================================================
// PANE 2: INTENT
// =========================================================================
function updateIntentCode() {
  const query = $('cmdk-input').value.trim()
  const learn = {
    phrase: $('learn-phrase').value.trim(),
    target: $('learn-target').value
  }
  const code = intentExample(query, cmdkTau, { cartridge: '/cartridges/editor.func', learn })
  setCodeBlock($('cmdk-code'), code)
}

// These are example inputs. Every match comes from the active model.
const commandExamples = {
  duplicate_selection: 'Make an exact copy of the selected card frame',
  group_layers: 'Group the selected layers into one folder',
  ungroup_selection: 'Ungroup these layers',
  align_left: 'Align these objects to their left edge',
  distribute_horizontally: 'Distribute the selected shapes evenly horizontally',
  bring_to_front: 'Bring this layer to the front',
  send_to_back: 'Send this layer to the back',
  export_png: 'Export the selected frame as PNG',
  export_svg: 'Export this as SVG',
  flatten_image: 'Flatten all visible layers down into one bitmap image',
  flip_horizontal: 'Mirror this layer from left to right',
  rotate_90_cw: 'Turn the selected layer 90 degrees clockwise',
  lock_layer: 'Freeze the selected layer to prevent edits',
  delete_selection: 'Delete the selected layer'
}

const commandPaths = {
  duplicate_selection: 'M5 10H3V3h7v2 M7 7h10v10H7z',
  group_layers: 'M2 8V2h6 M12 2h6v6 M18 12v6h-6 M8 18H2v-6 M6 6h8v8H6z',
  ungroup_selection: 'M2 2h7v7H2z M11 11h7v7h-7z',
  align_left: 'M3 2v16 M6 4h11v4H6z M6 12h7v4H6z',
  distribute_horizontally: 'M2 2v16 M18 2v16 M7 5h6v10H7z',
  bring_to_front: 'M3 3h10v10H3z M16 8h1v9H8v-1',
  send_to_back: 'M7 7h10v10H7z M4 12H3V3h9v1',
  export_png: 'M3 3h14v14H3z M3 14l4-4 3 3 3-4 4 5 M7 7h.5',
  export_svg: 'M3 10l7-7 7 7-7 7z M10 7v6 M7 10h6',
  flatten_image: 'M2 7l8-4 8 4-8 4z M2 11l8 4 8-4 M2 18h16',
  flip_horizontal: 'M10 2v16 M7 4L2 16h5z M13 4l5 12h-5z',
  rotate_90_cw: 'M17 8a7 7 0 1 0-2 7 M17 3v5h-5',
  lock_layer: 'M4 8h12v9H4z M7 8V6a3 3 0 0 1 6 0v2 M10 12v1',
  delete_selection: 'M3 5h14 M8 5V3h4v2 M5 5l1 12h8l1-12 M8 9v4 M12 9v4'
}

function populateCommands() {
  for (const cmd of PALETTE_COMMANDS) {
    const li = document.createElement('li')
    li.className = 'cmdk-item'
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.title = commandExamples[cmd.id]
    btn.innerHTML = `<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
      <path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="${commandPaths[cmd.id]}"/>
    </svg><span>${escapeHtml(cmd.label)}${cmd.disabled ? '<small>Disabled</small>' : ''}</span>`
    btn.addEventListener('click', () => {
      $('cmdk-input').value = commandExamples[cmd.id]
      runCmdk()
      if ($('cmdk-input').getBoundingClientRect().top < 76) {
        $('cmdk-input').scrollIntoView({ block: 'center' })
      }
    })
    li.append(btn)
    $('cmdk-list').append(li)
  }
}

function renderPaletteList(selectedLabel = null, blockedLabel = null) {
  for (const [i, item] of Array.from($('cmdk-list').children).entries()) {
    const { label } = PALETTE_COMMANDS[i]
    item.classList.toggle('is-selected', label === selectedLabel)
    item.classList.toggle('is-blocked', label === blockedLabel)
  }
}

function updateLearnStorageBadge() {
  const saved = readSavedMemory()
  const badge = $('learn-storage-badge')
  if (!saved) {
    badge.textContent = '0 B / 16 KB'
    return
  }
  const kb = (saved.byteLength / 1024).toFixed(1)
  badge.textContent = `${kb} KB saved`
}

function readSavedMemory() {
  try {
    const saved = localStorage.getItem(CMDK_STORAGE_KEY)
    return saved ? base64ToBytes(saved) : null
  } catch {
    return null
  }
}

let loadingIntent
async function getCmdkInstance() {
  if (cmdkInstance) return cmdkInstance
  const saved = readSavedMemory()
  const opts = { cartridge: '/cartridges/editor.func' }
  if (saved) opts.memory = saved
  loadingIntent ??= intent.create(PALETTE_COMMANDS, opts).finally(() => { loadingIntent = null })
  cmdkInstance = await loadingIntent
  markRuntimeLoaded()
  return cmdkInstance
}

async function runCmdk() {
  const serial = ++cmdkSerial
  const query = $('cmdk-input').value.trim()
  const footer = $('cmdk-footer')
  updateIntentInput()
  if (!query) return
  footer.textContent = cmdkInstance ? 'Running locally…' : 'Loading the intent model…'

  try {
    const inst = await getCmdkInstance()
    if (serial !== cmdkSerial) return
    const t0 = performance.now()
    const res = await inst.run(query, { escalateBelow: cmdkTau || undefined })
    if (serial !== cmdkSerial) return
    const ms = (performance.now() - t0).toFixed(1)

    const matchedLabel = res.status === 'resolved'
      ? (res.value ?? (Number.isInteger(res.index) ? PALETTE_COMMANDS[res.index]?.label : null))
      : null
    const blockedLabel = res.status === 'unavailable' && Number.isInteger(res.blocked)
      ? PALETTE_COMMANDS[res.blocked]?.label
      : null
    const conf = typeof res.confidence === 'number' ? ` (${Math.round(res.confidence * 100)}%)` : ''

    if (res.status === 'escalate' || res.route === 'escalate') {
      renderPaletteList(null, null)
      footer.innerHTML = `<strong>Escalated</strong>${conf} in ${ms} ms · Below the ${cmdkTau} threshold.`
    } else if (res.status === 'unavailable' || blockedLabel) {
      renderPaletteList(null, blockedLabel)
      footer.innerHTML = `<strong>Blocked:</strong> ${escapeHtml(blockedLabel || 'Unavailable')} (${ms} ms).`
    } else if (res.status === 'resolved' && matchedLabel) {
      renderPaletteList(matchedLabel, null)
      footer.innerHTML = `<strong>Matched:</strong> ${escapeHtml(matchedLabel)}${conf} in ${ms} ms.`
    } else {
      renderPaletteList(null, null)
      const detail = res.question || res.issues?.[0]?.reason || 'Try a more specific command.'
      footer.innerHTML = `<strong>No action taken</strong> (${escapeHtml(res.status)}, ${ms} ms) · ${escapeHtml(detail)}`
    }
  } catch (err) {
    if (serial !== cmdkSerial) return
    footer.textContent = `Error: ${sanitizePublicObject(err.message)}`
  }
}

function updateIntentInput() {
  const text = $('cmdk-input').value
  $('cmdk-run').disabled = !text.trim()
  $('cmdk-footer').textContent = text.trim()
    ? cmdkInstance ? 'Select Route to match a command.' : 'The first run loads a 15.8 MB model.'
    : 'Enter a command to try it.'
  for (const [i, button] of $('cmdk-presets').querySelectorAll('button').entries()) {
    button.setAttribute('aria-pressed', String(text === INTENT_PRESETS[i].q))
  }
  renderPaletteList()
  updateIntentCode()
}

function initIntentPane() {
  updateLearnStorageBadge()
  for (const p of INTENT_PRESETS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = p.label.replace(/ \(.*\)$/, '')
    btn.addEventListener('click', () => {
      $('cmdk-input').value = p.q
      runCmdk()
    })
    $('cmdk-presets').append(btn)
  }
  $('cmdk-input').value = INTENT_PRESETS[0].q
  $('cmdk-input').addEventListener('input', () => {
    cmdkSerial++
    updateIntentInput()
  })
  const targetSel = $('learn-target')
  for (const cmd of PALETTE_COMMANDS.filter(c => !c.disabled)) {
    const opt = document.createElement('option')
    opt.value = cmd.id
    opt.textContent = cmd.label
    targetSel.append(opt)
  }
  targetSel.value = 'delete_selection'
  targetSel.addEventListener('change', updateIntentCode)
  $('learn-phrase').addEventListener('input', updateIntentCode)
  populateCommands()
  updateIntentInput()

  $('cmdk-run').addEventListener('click', () => runCmdk())
  $('cmdk-input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      runCmdk()
    }
  })
  $('cmdk-code-copy').addEventListener('click', () => {
    copyText($('cmdk-code').dataset.raw || '', $('cmdk-code-copy'))
  })

  for (const btn of document.querySelectorAll('#cmdk-tau-group button[data-tau]')) {
    btn.addEventListener('click', () => {
      cmdkTau = Number(btn.dataset.tau)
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
    const statusEl = $('learn-status')
    if (!phrase || !targetCmd) {
      statusEl.textContent = 'Enter a phrase and choose a command.'
      return
    }
    const serial = cmdkSerial
    statusEl.textContent = 'Teaching locally…'
    $('learn-teach').disabled = true
    $('learn-reset').disabled = true
    try {
      const inst = await getCmdkInstance()
      const t0 = performance.now()
      await inst.learn(phrase, targetId)
      const us = ((performance.now() - t0) * 1000).toFixed(0)
      const memBytes = inst.exportMemory()
      let saved
      try {
        localStorage.setItem(CMDK_STORAGE_KEY, bytesToBase64(memBytes))
        saved = 'Saved locally.'
      } catch {
        saved = 'Storage unavailable. This correction lasts until you leave the page.'
      }
      updateLearnStorageBadge()
      statusEl.textContent = `Taught "${phrase}" → ${targetCmd.label} in ${us} µs. ${saved}`
      if (serial === cmdkSerial) {
        $('cmdk-input').value = phrase
        await runCmdk()
      }
    } catch (err) {
      statusEl.textContent = `Error: ${sanitizePublicObject(err.message)}`
    } finally {
      $('learn-teach').disabled = false
      $('learn-reset').disabled = false
    }
  })

  $('learn-recall').addEventListener('click', () => {
    const phrase = $('learn-phrase').value.trim()
    if (!phrase) {
      $('learn-status').textContent = 'Enter a phrase to recall.'
      return
    }
    $('cmdk-input').value = phrase
    runCmdk()
  })

  $('learn-mem-dl').addEventListener('click', async () => {
    try {
      const inst = await getCmdkInstance()
      downloadBytes(inst.exportMemory(), 'editor.mem.func')
    } catch (err) {
      $('learn-status').textContent = sanitizePublicObject(err.message)
    }
  })

  $('learn-reset').addEventListener('click', () => {
    try {
      localStorage.removeItem(CMDK_STORAGE_KEY)
    } catch {
      // The in-memory model can still be reset when storage is unavailable.
    }
    cmdkSerial++
    updateIntentInput()
    if (cmdkInstance) cmdkInstance.resetMemory()
    else loadingIntent?.then(inst => inst.resetMemory()).catch(() => {})
    updateLearnStorageBadge()
    $('learn-status').textContent = 'Memory cleared.'
  })
}

// =========================================================================
// BOOT
// =========================================================================
function boot() {
  for (const btn of document.querySelectorAll('[data-pg-tab]')) {
    btn.addEventListener('click', () => setActiveTab(btn.dataset.pgTab))
    btn.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const other = activeTab === 'extract' ? 'intent' : 'extract'
      setActiveTab(e.key === 'Home' ? 'extract' : e.key === 'End' ? 'intent' : other)
      $(activeTab).focus()
    })
  }

  window.addEventListener('hashchange', () => {
    if (location.hash !== '#top') setActiveTab(tabFromHash(), false)
  })

  initExtractPane()
  initIntentPane()

  setActiveTab(tabFromHash(), false)
}

boot()
