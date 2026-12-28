// Interactive Playground controller for funcs.com (/playground).
// Zero initial WASM/model fetches: boots synchronously in pure JS and loads weights lazily
// only when the user triggers a neural mode (zeroshot, cartridge, intent).

import {
  extract,
  intent,
  configure
} from '/dist/index.mjs'
import { MANIFEST } from '/dist/models.mjs'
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
  flattenSchemaFields,
  bytesToBase64,
  base64ToBytes,
  downloadBytes,
  sanitizePublicObject,
  getSiteModelBaseUrl
} from '/site/lib/ui.mjs'

import { renderFields } from './playground-fields.mjs'

configure({ modelBaseUrl: getSiteModelBaseUrl(), backend: 'auto' })

const CMDK_STORAGE_KEY = 'funcs:v01:cmdk_mem_b64'

let currentIntent = 0
const intentDrafts = new Map()
const syncSchema = structuredClone(SYNC_EXTRACT_SCHEMA)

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
}

function modelSize(tier, cartridge) {
  const model = MANIFEST.models[tier]
  const bytes = model.rawBytes + MANIFEST.vocabs[model.vocab].rawBytes
    + (cartridge ? MANIFEST.cartridges[cartridge].rawBytes : 0)
  return `${(bytes / 1e6).toFixed(1)} MB total`
}

const scenarios = [
  ['notes', 'Project notes', 'M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h8'],
  ['booking', 'Bookings', 'M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4'],
  ['invoice', 'Invoices', 'M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2z M9 10h6 M9 14h6'],
  ['support', 'Support tickets', 'M3 15v-3a9 9 0 0 1 18 0v4 M3 12h4v6H5a2 2 0 0 1-2-2z M21 12h-4v6h4z M20 18q0 4-7 3'],
  ['match', INTENT_PRESETS[0].label, 'M4 5l7 7-7 7 M13 19h7'],
  ['disabled', INTENT_PRESETS[1].label, 'M8 10V7a4 4 0 0 1 8 0v3 M5 10h14v11H5z M12 14v3'],
  ['change', INTENT_PRESETS[2].label, 'M4 5v6h6 M4 11a8 8 0 1 1 2 7'],
  ['ambiguous', INTENT_PRESETS[3].label, 'M10 3h4v4h-4z M3 17h4v4H3z M17 17h4v4h-4z M12 7v5 M5 17v-5h14v5'],
  ['negation', INTENT_PRESETS[4].label, 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M8 12h8']
]
const firstIntent = scenarios.length - INTENT_PRESETS.length

function selectExample(key, updateHash = true) {
  const index = Math.max(0, scenarios.findIndex(([id]) => id === key))
  const [id] = scenarios[index]
  const isIntent = index >= firstIntent
  const fn = isIntent ? 'intent' : 'extract'
  for (const button of document.querySelectorAll('[data-example]')) {
    button.setAttribute('aria-pressed', String(button.dataset.example === id))
  }
  $('pg-mobile').value = id
  $('pg-guide').textContent = isIntent
    ? 'Describe an action to see which editor command matches your request.'
    : 'Edit the text, then select a field to see where it came from.'
  $('pane-extract').hidden = isIntent
  $('pane-intent').hidden = !isIntent
  for (const name of ['ext-code', 'ext-code-copy']) $(name).hidden = isIntent
  for (const name of ['cmdk-code', 'cmdk-code-copy']) $(name).hidden = !isIntent
  $('pg-filename').textContent = fn + '.js'
  $('pg-docs').href = '/docs?fn=' + fn
  if (isIntent) {
    currentIntent = index - firstIntent
    $('cmdk-input').value = intentDrafts.get(currentIntent) ?? INTENT_PRESETS[currentIntent].q
    if (updateHash || cmdkInstance) runCmdk()
    else updateIntentInput()
  } else {
    extDomain = CARTRIDGE_DOMAINS.find(d => d.id === id) || CARTRIDGE_DOMAINS[0]
    setExtractEngineUI(index === 0 ? 'sync' : 'cartridge')
    populateExtractPresets()
    populateExtractTeachFields()
    runExtract()
  }
  if (updateHash) history.replaceState(null, '', '#' + (id === 'notes' || id === 'match' ? fn : id))
}

function readLocation() {
  const id = location.hash.slice(1)
  if (id === 'train') return location.replace('/trainer')
  if (id !== 'top') selectExample(id === 'intent' ? 'match' : id, false)
}

// =========================================================================
// PANE 1: EXTRACT
// =========================================================================
function updateExtractCode() {
  let code
  if (extEngine === 'sync') {
    code = extractExample($('ext-input').value, syncSchema)
  } else {
    const text = JSON.stringify($('ext-input').value)
    const run = extEngine === 'zeroshot'
      ? `const result = await extract.async(text, schema, { tier: 'light' })`
      : `// Serve ${extDomain.file} at ${extDomain.url}
const extractor = await extract.create(schema, {
  tier: 'light',
  cartridge: '${extDomain.url}'
})
const result = await extractor.run(text)
extractor.dispose()`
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
const presetIndices = new Map()
function populateExtractPresets() {
  const key = extEngine === 'sync' ? 'sync' : extDomain.id
  const presets = extEngine === 'sync' ? SYNC_EXTRACT_PRESETS : extDomain.presets
  const select = $('ext-presets')
  select.replaceChildren(...presets.map(p => new Option(p.label.replace(/ \(.*\)$/, ''), p.text)))
  select.selectedIndex = presetIndices.get(key) || 0
  const input = $('ext-input')
  input.value = drafts.get(key) ?? select.value
  input.scrollTop = 0
  function restore() {
    presetIndices.set(key, select.selectedIndex)
    input.value = select.value
    input.scrollTop = 0
    runExtract()
  }
  select.onchange = restore
  $('ext-reset').onclick = restore
}

function showSchema() {
  const simple = extEngine === 'sync'
  const schema = simple ? syncSchema : extDomain.schema
  const fields = flattenSchemaFields(schema)
  $('schema-count').textContent = fields.length + ' fields'
  const list = $('schema-fields')
  list.replaceChildren()
  for (const name of fields) {
    const spec = name.split('.').reduce((obj, part) => {
      const def = obj[part.replace('[]', '')]
      return def.items?.properties || def.properties || def
    }, schema)
    const row = document.createElement(simple ? 'label' : 'div')
    const label = document.createElement('span')
    label.textContent = name
    const type = document.createElement('span')
    type.textContent = [spec.type, spec.unit].filter(Boolean).join(' · ')
    row.append(label, type)
    if (simple) {
      const required = document.createElement('input')
      required.type = 'checkbox'
      required.checked = !!spec.required
      required.addEventListener('change', () => {
        spec.required = required.checked
        runExtract()
      })
      row.append(required, 'Required')
    } else if (spec.required) row.append('Required')
    list.append(row)
  }
}

function populateExtractTeachFields() {
  $('ext-mem-badge').textContent = learnedSizes.get(extDomain.id) || '0 B saved'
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
  $('ext-fields').replaceChildren()
  $('ext-message').textContent = message
  $('ext-message').dataset.kind = kind
  $('ext-status-pill').textContent = ''
  $('ext-json').textContent = message
  $('ext-json-copy').disabled = true
  $('ext-banner').textContent = ''
}

function renderExtractResult(text, res, ms, backend) {
  $('ext-message').dataset.kind = 'ok'
  renderFields(text, res, extEngine === 'sync' ? syncSchema : extDomain.schema)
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
  $('ext-banner').textContent = (extEngine === 'sync' ? '' : backend + ' · ') + ms + ' ms'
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
    const res = extract(text, syncSchema)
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
  $('ext-cost').textContent = isNeural ? 'Run after editing' : 'Updates as you type'
  $('ext-run').hidden = !isNeural
  $('ext-sync').hidden = isNeural
  $('ext-engine-group').hidden = !isNeural
  $('model-detail').hidden = !isNeural
  const cartridge = extEngine === 'cartridge' ? extDomain.id : null
  $('model-detail').textContent = isNeural ? `Funcs Light · ${modelSize('light', cartridge)}` : ''
  $('ext-teach-drawer').hidden = extEngine !== 'cartridge'
  showSchema()
}

function initExtractPane() {
  for (const btn of document.querySelectorAll('[data-ext-engine]')) {
    btn.addEventListener('click', () => {
      setExtractEngineUI(btn.dataset.extEngine)
      runExtract()
    })
  }
  $('ext-input').addEventListener('input', () => {
    const text = $('ext-input').value
    if (extEngine === 'sync' || !text.trim()) return runExtract()
    extSerial++
    drafts.set(extDomain.id, text)
    updateExtractCode()
    $('ext-run').disabled = false
    clearExtraction('Select Extract to update the result.')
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
      learnedSizes.set(domain.id, `${(memBytes.byteLength / 1000).toFixed(1)} KB saved`)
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
    $('ext-mem-badge').textContent = '0 B saved'
    $('ext-learn-status').textContent = 'Memory cleared.'
    if (extEngine === 'cartridge') {
      await runExtract()
    }
  })

}

// Pass availability on every call so a disabled command can also be re-enabled.
const commands = PALETTE_COMMANDS.map(({ id, label }) => ({ id, label }))
const disabled = new Set(PALETTE_COMMANDS.flatMap((cmd, i) => cmd.disabled ? [i] : []))
const disabledIndices = () => [...disabled].sort((a, b) => a - b)

// =========================================================================
// PANE 2: INTENT
// =========================================================================
function updateIntentCode() {
  const query = $('cmdk-input').value.trim()
  const learn = {
    phrase: $('learn-phrase').value.trim(),
    target: $('learn-target').value
  }
  const code = intentExample(query, cmdkTau, { cartridge: '/cartridges/intent-editor.func', learn, commands, disabled: disabledIndices() })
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
  for (const [i, cmd] of PALETTE_COMMANDS.entries()) {
    const li = document.createElement('li')
    li.className = 'cmdk-item'
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.title = commandExamples[cmd.id]
    btn.innerHTML = `<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
      <path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="${commandPaths[cmd.id]}"/>
    </svg><span>${escapeHtml(cmd.label)}</span>`
    btn.addEventListener('click', () => {
      $('cmdk-input').value = commandExamples[cmd.id]
      runCmdk()
      if ($('cmdk-input').getBoundingClientRect().top < 76) {
        $('cmdk-input').scrollIntoView({ block: 'center' })
      }
    })
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.setAttribute('role', 'switch')
    toggle.setAttribute('aria-label', cmd.label)
    function updateSwitch() {
      toggle.textContent = disabled.has(i) ? 'Disabled' : 'Enabled'
      toggle.setAttribute('aria-checked', String(!disabled.has(i)))
      $('cmdk-count').textContent = `${commands.length} · ${disabled.size} disabled`
    }
    toggle.addEventListener('click', () => {
      if (disabled.has(i)) disabled.delete(i)
      else disabled.add(i)
      updateSwitch()
      const targets = $('learn-target')
      targets.options[i].disabled = disabled.has(i)
      if (targets.selectedIndex < 0 || disabled.has(targets.selectedIndex)) {
        targets.selectedIndex = commands.findIndex((_, index) => !disabled.has(index))
      }
      runCmdk()
    })
    updateSwitch()
    li.append(btn, toggle)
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
    badge.textContent = '0 B saved'
    return
  }
  const kb = (saved.byteLength / 1000).toFixed(1)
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
  const opts = { cartridge: '/cartridges/intent-editor.func' }
  if (saved) opts.memory = saved
  loadingIntent ??= intent.create(commands, opts).finally(() => { loadingIntent = null })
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

  $('cmdk-json').textContent = footer.textContent
  try {
    const inst = await getCmdkInstance()
    if (serial !== cmdkSerial) return
    const t0 = performance.now()
    const res = await inst.run(query, { disabled: disabledIndices(), escalateBelow: cmdkTau || undefined })
    if (serial !== cmdkSerial) return
    const ms = (performance.now() - t0).toFixed(1)

    const matchedLabel = res.status === 'resolved'
      ? (res.value ?? (Number.isInteger(res.index) ? PALETTE_COMMANDS[res.index]?.label : null))
      : null
    const blockedLabel = res.status === 'unavailable' && Number.isInteger(res.blocked)
      ? PALETTE_COMMANDS[res.blocked]?.label
      : null
    const resolved = res.status === 'resolved'
    const percent = n => (n > 0.995 && n < 1) ? '>99%' : (n > 0 && n < 0.005) ? '<1%' : Math.round(n * 100) + '%'
    renderPaletteList(matchedLabel, blockedLabel)
    const title = blockedLabel ? 'Blocked' : resolved ? 'Matched' : res.status === 'escalate' ? 'Needs review' : 'No action taken'
    const detail = blockedLabel ? 'This command is disabled. Enable it under Commands to try again.'
      : resolved ? `${percent(res.confidence)} confidence${res.learned ? ' · Learned phrase' : ''}`
      : res.status === 'escalate' ? `Confidence is below your ${cmdkTau} threshold. No request was sent.`
      : res.question || res.issues?.[0]?.reason || 'Try a more specific command.'
    const label = matchedLabel || blockedLabel
    footer.innerHTML = `<strong>${title}${label ? ': ' + escapeHtml(label) : ''}</strong>${escapeHtml(detail)}`
    $('cmdk-candidates').innerHTML = (res.ranked || res.candidates || []).slice(0, 3).map(item => {
      return `<div><span>${escapeHtml(commands[item.index]?.label || item.value)}</span>
        <meter min="0" max="100" value="${item.score * 100}" aria-label="Match score"></meter><span>${escapeHtml(percent(item.score))}</span></div>`
    }).join('')
    $('cmdk-status-pill').textContent = res.status
    $('cmdk-status-pill').dataset.tone = resolved ? 'ok' : 'warn'
    $('cmdk-banner').textContent = ms + ' ms'
    $('cmdk-size').textContent = 'Runs locally'
    setCodeBlock($('cmdk-json'), JSON.stringify(sanitizePublicObject(res), null, 2))
    $('cmdk-json').scrollTop = 0
    $('cmdk-json-copy').disabled = false
  } catch (err) {
    if (serial !== cmdkSerial) return
    footer.textContent = `Error: ${sanitizePublicObject(err.message)}`
    $('cmdk-json').textContent = footer.textContent
  }
}

function updateIntentInput() {
  const text = $('cmdk-input').value
  $('cmdk-run').disabled = !text.trim()
  $('cmdk-footer').textContent = text.trim() ? 'Select Match command to try this request.' : 'Enter a command to try it.'
  $('cmdk-json').textContent = $('cmdk-footer').textContent
  $('cmdk-json-copy').disabled = true
  $('cmdk-candidates').replaceChildren()
  $('cmdk-status-pill').textContent = ''
  $('cmdk-banner').textContent = ''
  renderPaletteList()
  updateIntentCode()
}

function initIntentPane() {
  updateLearnStorageBadge()
  $('cmdk-reset').addEventListener('click', () => {
    intentDrafts.delete(currentIntent)
    $('cmdk-input').value = INTENT_PRESETS[currentIntent].q
    runCmdk()
  })
  $('cmdk-input').addEventListener('input', () => {
    intentDrafts.set(currentIntent, $('cmdk-input').value)
    cmdkSerial++
    updateIntentInput()
  })
  const targetSel = $('learn-target')
  for (const cmd of PALETTE_COMMANDS) {
    const opt = document.createElement('option')
    opt.disabled = cmd.disabled
    opt.value = cmd.id
    opt.textContent = cmd.label
    targetSel.append(opt)
  }
  targetSel.value = 'delete_selection'
  targetSel.addEventListener('change', updateIntentCode)
  $('learn-phrase').addEventListener('input', updateIntentCode)
  populateCommands()
  $('cmdk-commands').addEventListener('toggle', () => {
    const list = $('cmdk-list')
    const current = list.querySelector('.is-blocked, .is-selected')
    if (current) list.scrollTop = current.offsetTop - list.clientHeight / 2
  })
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
      $('cmdk-threshold').textContent = btn.textContent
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
  let group
  for (const [i, [id, label, path]] of scenarios.entries()) {
    if (i === 0 || i === firstIntent) {
      group = document.createElement('optgroup')
      group.label = i === 0 ? 'extract()' : 'intent()'
      $('pg-mobile').append(group)
    }
    group.append(new Option(label, id))
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.example = id
    button.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>${escapeHtml(label)}`
    button.addEventListener('click', () => selectExample(id))
    $(i < firstIntent ? 'ext-examples' : 'cmdk-presets').append(button)
  }
  $('pg-mobile').addEventListener('change', () => selectExample($('pg-mobile').value))
  for (const key of ['ext', 'cmdk']) {
    const json = $(key + '-json')
    const buttons = json.closest('.pg-result').querySelectorAll('[data-view]')
    for (const button of buttons) {
      button.addEventListener('click', () => {
        for (const option of buttons) option.setAttribute('aria-pressed', String(button === option))
        json.hidden = button.dataset.view !== 'json'
        $(key + '-preview').hidden = !json.hidden
      })
    }
    const copy = $(key + '-json-copy')
    copy.addEventListener('click', () => copyText(json.textContent, copy))
  }
  const dialog = document.querySelector('.pg-code')
  $('pg-show-code').addEventListener('click', () => {
    dialog.showModal()
    dialog.querySelector('pre:not([hidden])').scrollTop = 0
  })
  $('pg-close-code').addEventListener('click', () => dialog.close())
  initExtractPane()
  $('cmdk-size').textContent = modelSize('intent', 'editor')
  initIntentPane()
  selectExample('notes', false)
  window.addEventListener('hashchange', readLocation)
  if (location.hash) readLocation()
}

boot()
