import { configure, extract, intent } from '/dist/index.mjs'
import {
  SYNC_EXTRACT_SCHEMA, extractCall, extractExample, intentCall, intentExample,
  CARTRIDGE_DOMAINS, PALETTE_COMMANDS, SETUP_SNIPPETS
} from '/site/data/demos.mjs'
import {
  $, collectSpans, copyText, escapeHtml, getSiteModelBaseUrl, highlightCode, setCodeBlock
} from '/site/lib/ui.mjs'

configure({ modelBaseUrl: getSiteModelBaseUrl(), backend: 'auto' })

const { contact, budget, timeout, dueDate, priority } = SYNC_EXTRACT_SCHEMA
const schema = { contact, budget, durationSec: timeout, dueDate, priority }
const threshold = 0.7
// Keep short option pairs together when a schema line wraps on a phone.
const callLines = extractCall(schema).split('\n').map(line => {
  const field = line.match(/^  (\w+):/)?.[1]
  const html = line.split(/((?:required|type|unit): (?:true|false|"[^"]*")(?: },?)?)/)
    .map((part, i) => i % 2 ? `<span class="option-pair">${highlightCode(part)}</span>` : highlightCode(part))
    .join('')
  return { field, html }
})

// The list, live palette and copyable example share the same command indices.
const featuredCount = 4
const menu = [
  ['duplicate_selection', 'Duplicate my selection'],
  ['export_png', 'Export the selection as PNG'],
  ['flatten_image', 'Flatten all visible layers down into one bitmap image'],
  ['flip_horizontal', 'Flip this horizontally'],
  ['group_layers', 'Group the layers'],
  ['ungroup_selection', 'Ungroup the selection'],
  ['align_left', 'Align these to the left'],
  ['distribute_horizontally', 'Distribute horizontally with even spacing'],
  ['bring_to_front', 'Bring this to the front'],
  ['send_to_back', 'Send this to the back'],
  ['export_svg', 'Export this as SVG'],
  ['rotate_90_cw', 'Rotate it 90° clockwise'],
  ['lock_layer', 'Lock this layer'],
  ['delete_selection', 'Delete the selected items']
].map(([id, example]) => {
  const { label, disabled } = PALETTE_COMMANDS.find(command => command.id === id)
  return { id, label, disabled, example }
})

const examples = {
  extract: [
    'Book a 2h30m session for nadia@example.com by 2027-07-12. Budget: $250. Priority: high.',
    'Send a quote to leo@example.com for $1,200 by 2027-03-05. Allow 45 minutes, priority medium.',
    'I need this by 2027-01-18. Contact alex@example.com. Budget still pending.',
    'Budget is 640 USD for 3h. Email team@example.com by 2027-09-30. Priority: low.'
  ],
  intent: menu.slice(0, featuredCount).map(command => command.example)
}
const drafts = { extract: examples.extract[0], intent: examples.intent[0] }
const indices = { extract: 0, intent: 0 }
const input = $('hero-input')
const highlights = $('hero-spans')
const output = $('hero-json')
const status = $('hero-status-pill')
const run = $('hero-intent-run')
const tabs = [...document.querySelectorAll('[data-hero-tab]')]
let active = 'extract'
let palette
let loading = false
let timer
let revision = 0

// Pass availability per call so even the initially disabled command can be enabled.
const commands = menu.map(({ id, label }) => ({ id, label }))
const disabled = new Set()
const expand = $('command-expand')
const commandRows = menu.map(({ label, example }, index) => {
  const row = document.createElement('li')
  row.innerHTML = `<button type="button" class="command-example" title="Try an example request">
    <span aria-hidden="true">${index}</span>${escapeHtml(label)}</button>
    <button type="button" role="switch" aria-label="${escapeHtml(label)}"></button>`
  row.querySelector('.command-example').addEventListener('click', () => {
    input.value = example
    input.scrollTop = 0
    refresh()
  })
  const toggle = row.querySelector('[role="switch"]')
  toggle.addEventListener('click', () => {
    if (disabled.has(index)) disabled.delete(index)
    else disabled.add(index)
    refresh()
  })
  $('command-list').append(row)
  return { row, toggle }
})

function resetCommands() {
  disabled.clear()
  menu.forEach((command, index) => {
    if (command.disabled) disabled.add(index)
  })
}

function renderCommands() {
  const expanded = expand.getAttribute('aria-expanded') === 'true'
  expand.textContent = expanded ? 'Show fewer' : `Show all ${menu.length}`
  $('command-count').textContent = `${disabled.size} disabled`
  commandRows.forEach(({ row, toggle }, index) => {
    const enabled = !disabled.has(index)
    row.hidden = !expanded && index >= featuredCount && !row.dataset.outcome && !row.contains(document.activeElement)
    toggle.setAttribute('aria-checked', String(enabled))
    toggle.textContent = enabled ? 'Enabled' : 'Disabled'
  })
}

expand.addEventListener('click', () => {
  expand.setAttribute('aria-expanded', String(expand.getAttribute('aria-expanded') !== 'true'))
  renderCommands()
})
resetCommands()

// Keep native caret, selection, undo and paste. Only the non-interactive
// underlay is rebuilt, using the exact offsets returned by extract().
function paintSpans(text, spans) {
  let cursor = 0
  let html = ''
  for (const span of collectSpans(spans).sort((a, b) => a.start - b.start)) {
    if (span.start < cursor) continue
    html += escapeHtml(text.slice(cursor, span.start))
    html += `<mark class="span-hit ${span.path}">${escapeHtml(span.text)}</mark>`
    cursor = span.end
  }
  highlights.innerHTML = html + escapeHtml(text.slice(cursor)) + '\n'
  highlights.scrollTop = input.scrollTop
}

function showFields(text) {
  const result = extract(text, schema)
  paintSpans(text, result.spans)
  const missing = new Set(result.issues.filter(issue => issue.code === 'MISSING_REQUIRED_FIELD').map(issue => issue.field))
  $('hero-call').innerHTML = callLines.map(({ field, html }) => {
    if (!field) return html
    return missing.has(field)
      ? `<mark class="field-line missing-field">${html}</mark>`
      : `<span class="field-line">${html}</span>`
  }).join('\n')
  status.textContent = result.status
  status.dataset.tone = result.status === 'resolved' ? 'ok' : 'warn'
  const fields = Object.entries(result.fields)
  const rows = fields.map(([name, value]) => {
    const source = result.spans[name]
    const json = escapeHtml(JSON.stringify(value))
    if (!source) return `  "${name}": ${json}`
    return `  "${name}": <button type="button" class="${name}" data-start="${source.start}" data-end="${source.end}" title="Edit ${name} in the text" aria-label="Edit ${name}, ${json}">${json}</button>`
  })
  output.innerHTML = rows.length ? `{\n${rows.join(',\n')}\n}` : '{}'
  $('hero-question').textContent = result.question || ''
}

function promptIntent(message, state) {
  status.textContent = state
  status.dataset.tone = state === 'error' ? 'warn' : ''
  $('intent-hint').textContent = message
  $('intent-start').hidden = state === 'matching'
  output.hidden = state !== 'matching'
  output.textContent = ''
  run.disabled = loading || !input.value.trim()
  run.textContent = loading ? 'Loading…' : state === 'error' ? 'Retry' : 'Run intent'
}

async function matchIntent(id, options) {
  try {
    const match = await palette.run(input.value, { disabled: options.disabled })
    if (id !== revision) return
    $('intent-start').hidden = true
    output.hidden = false
    status.textContent = match.status
    status.dataset.tone = match.status === 'resolved' ? 'ok' : 'warn'
    const { value, route, confidence, question } = match
    const blocked = commands[match.blocked]?.label
    const selected = commandRows[match.blocked ?? match.index]
    if (selected) {
      selected.row.dataset.outcome = blocked ? 'blocked' : 'matched'
      selected.row.hidden = false
    }
    setCodeBlock(output, JSON.stringify({
      value, id: match.id, route, confidence, blocked, question: question || undefined
    }, null, 2))
  } catch {
    if (id === revision) promptIntent('Couldn’t match that command. Edit the text or try again.', 'error')
  }
}

// The page and both tabs are usable without a model download. Only the
// first explicit run starts it, and the latest draft wins during loading.
run.addEventListener('click', async () => {
  if (!palette) {
    loading = true
    refresh()
    try {
      palette = await intent.create(commands, { escalateBelow: threshold })
    } catch {
      loading = false
      if (active === 'intent') promptIntent('Couldn’t load the model. Check your connection and retry.', 'error')
      return
    }
    loading = false
  }
  if (active === 'intent') refresh()
})

function refresh() {
  const text = input.value
  drafts[active] = text
  const id = ++revision
  clearTimeout(timer)
  const changed = active === 'intent' && menu.some((cmd, i) => cmd.disabled !== disabled.has(i))
  $('hero-reset').hidden = !changed && text === examples[active][indices[active]]
  $('intent-options').hidden = active !== 'intent'
  if (active === 'extract') {
    setCodeBlock($('hero-code'), extractExample(text, schema))
    $('intent-start').hidden = true
    output.hidden = false
    showFields(text)
    return
  }

  highlights.replaceChildren()
  for (const { row } of commandRows) delete row.dataset.outcome
  renderCommands()
  const options = { commands, disabled: [...disabled].sort((a, b) => a - b) }
  setCodeBlock($('hero-code'), intentExample(text, threshold, options))
  setCodeBlock($('hero-call'), intentCall(threshold, options))
  $('hero-question').textContent = ''
  if (loading) return promptIntent('Loading the intent model on this device…', 'loading')
  if (!text.trim()) return promptIntent('Type a request to match it to an editor command.', '')
  if (!palette) return promptIntent('17.9 MB on first use. Matches update as you edit.', '')
  promptIntent('Matching your request…', 'matching')
  timer = setTimeout(() => matchIntent(id, options), 180)
}

function selectFunction(tab) {
  active = tab.dataset.heroTab
  for (const button of tabs) {
    button.setAttribute('aria-selected', String(button === tab))
    button.tabIndex = button === tab ? 0 : -1
  }
  $('hero-panel').setAttribute('aria-labelledby', tab.id)
  $('hero-input-label').textContent = active === 'extract' ? 'Edit text' : 'Edit command'
  $('hero-output-label').textContent = active === 'extract' ? 'result.fields' : 'match'
  $('hero-full-code-name').textContent = active + '.js'
  input.placeholder = active === 'extract' ? 'Try an email, a budget and a date…' : 'Describe an editor action…'
  input.value = drafts[active]
  input.scrollTop = 0
  refresh()
}

for (const tab of tabs) {
  tab.addEventListener('click', () => selectFunction(tab))
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - tabs.indexOf(tab)
    event.preventDefault()
    tabs[next].focus()
    tabs[next].click()
  })
}

const fullCode = $('hero-full-code')
$('hero-show-code').addEventListener('click', () => {
  fullCode.showModal()
  $('hero-full-code-pre').scrollTop = 0
})
$('hero-close-code').addEventListener('click', () => fullCode.close())
output.addEventListener('click', event => {
  const field = event.target.closest('button[data-start]')
  if (!field) return
  input.focus()
  input.setSelectionRange(Number(field.dataset.start), Number(field.dataset.end))
  const mark = highlights.querySelector('.' + field.className)
  if (mark) {
    const offset = mark.getBoundingClientRect().top - highlights.getBoundingClientRect().top
    if (offset < 0 || offset + mark.offsetHeight > input.clientHeight) {
      input.scrollTop += offset - input.clientHeight / 2
    }
  }
})
input.addEventListener('input', refresh)
input.addEventListener('scroll', () => { highlights.scrollTop = input.scrollTop })
function resetExample() {
  input.value = examples[active][indices[active]]
  input.scrollTop = 0
  refresh()
}
$('hero-reset').addEventListener('click', () => {
  if (active === 'intent') resetCommands()
  resetExample()
})
$('hero-next').addEventListener('click', () => {
  indices[active] = (indices[active] + 1) % examples[active].length
  resetExample()
})

// Fixed samples keep the speed test independent of edits in the hero.
const invoices = [
  'Invoice INV-104 from Harbor Paper. Subtotal $400.00, tax $32.00, total $432.00. Due July 15, 2027.',
  'Copper Mill sent invoice F137 for USD 209.41. Paid in full on 2027-01-12.',
  'Invoice #3802 from Elm Street Print, net 30. 12 posters at $15 each. Total due $180.',
  'Bill INV-311 from Vale Studio. Design services $800, hosting $40. Total $840. Due on receipt.',
  'Invoice 7028 from Cedar Office Supply. Currency: USD. Subtotal $500. Tax $25. Total $525. Unpaid.',
  'Invoice #K-291 from Paper Finch. Please pay $90 by 2027-03-05. Reference PO-8804.',
  'North Pier Rentals • Invoice NR-904 • Equipment hire £250 plus VAT £50 • Total £300.',
  'Invoice INV-532 from Birch Lighting. 4 desk lamps at $45 each. Total $180. Paid by card.',
  'Bill #A-210 from Summit Freight for express shipping. Total EUR 210.00. Due in 14 days.',
  'Invoice INV-810 from Lakeview Press. Subtotal $1,250, tax $100, total $1,350. Terms: Net 30.'
]

function duration(ms) {
  return ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms.toFixed(1) + ' ms'
}

const benchRun = $('bench-run')
benchRun.addEventListener('click', async () => {
  const domain = CARTRIDGE_DOMAINS.find(item => item.id === 'invoice')
  const progress = $('bench-progress')
  benchRun.disabled = true
  benchRun.textContent = 'Running…'
  $('bench-stats').hidden = true
  $('bench-hint').hidden = true
  progress.textContent = 'Loading Funcs Light and the invoice Cartridge…'
  let model
  try {
    const start = performance.now()
    model = await extract.create(domain.schema, { tier: 'light', cartridge: domain.url })
    const setup = performance.now() - start
    const times = []
    for (const text of invoices) {
      progress.textContent = `Processing invoice ${times.length + 1} of ${invoices.length}…`
      // Let the browser paint between calls, outside the measured interval.
      await new Promise(resolve => setTimeout(resolve, 0))
      const before = performance.now()
      await model.run(text)
      times.push(performance.now() - before)
    }
    times.sort((a, b) => a - b)
    const mid = times.length / 2
    const median = (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(mid)]) / 2
    $('bench-setup').textContent = duration(setup)
    $('bench-median').textContent = duration(median)
    $('bench-count').textContent = times.length
    progress.textContent = ''
    $('bench-stats').hidden = false
    benchRun.textContent = 'Run again'
  } catch {
    progress.textContent = model ? 'Extraction stopped. Try running the benchmark again.'
      : 'Couldn’t load the model or Cartridge. Check your connection and try again.'
    benchRun.textContent = 'Retry'
  } finally {
    model?.dispose()
    benchRun.disabled = false
  }
})

const patterns = document.querySelectorAll('[data-setup]')
function selectPattern(button) {
  for (const item of patterns) item.setAttribute('aria-pressed', String(item === button))
  const key = button.dataset.setup
  $('setup-trainer').hidden = key !== 'cartridge'
  $('setup-filename').textContent = key === 'selfHost' || key === 'cartridge' ? 'Terminal' : key + '.js'
  setCodeBlock($('setup-code'), SETUP_SNIPPETS[key])
}
for (const item of patterns) item.addEventListener('click', () => selectPattern(item))

$('setup-copy').addEventListener('click', e => copyText($('setup-code').dataset.raw, e.currentTarget))
$('hero-full-code-copy').addEventListener('click', e => copyText($('hero-code').dataset.raw, e.currentTarget))
$('install-copy-btn').addEventListener('click', e => copyText('npm install @rosswaycaster/funcs', e.currentTarget))
selectPattern(patterns[0])
selectFunction(tabs[0])
