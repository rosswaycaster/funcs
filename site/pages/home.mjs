import { configure, extract, intent } from '/dist/index.mjs'
import {
  SYNC_EXTRACT_SCHEMA, extractCall, extractExample, intentCall, intentExample,
  PALETTE_COMMANDS, SETUP_SNIPPETS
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

const examples = {
  extract: [
    'Book a 2h30m session for nadia@northstar.io by 2027-07-12. Budget: $250. Priority: high.',
    'Send a quote to leo@studio.co for $1,200 by 2027-03-05. Allow 45 minutes, priority medium.',
    'I need this by 2027-01-18. Contact alex@example.com. Budget still pending.',
    'Budget is 640 USD for 3h. Email team@cove.io by 2027-09-30. Priority: low.'
  ],
  intent: [
    'Make an exact copy of the selected card frame',
    'Export the selected frame as PNG',
    'Flatten all visible layers down into one bitmap image',
    'Turn the badge 90 degrees clockwise, wait no, mirror it left to right instead'
  ]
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
  $('intent-start').hidden = false
  output.hidden = true
  output.textContent = ''
  run.disabled = loading || !input.value.trim()
  run.hidden = state === 'matching'
  run.textContent = loading ? 'Loading…' : state === 'error' ? 'Retry' : 'Run intent'
}

async function matchIntent(id) {
  try {
    const match = await palette.run(input.value)
    if (id !== revision) return
    $('intent-start').hidden = true
    output.hidden = false
    status.textContent = match.status
    status.dataset.tone = match.status === 'resolved' ? 'ok' : 'warn'
    const { value, route, confidence, question } = match
    const blocked = PALETTE_COMMANDS[match.blocked]?.label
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
      palette = await intent.create(PALETTE_COMMANDS, {
        cartridge: '/cartridges/editor.func', escalateBelow: threshold
      })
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
  $('hero-reset').hidden = text === examples[active][indices[active]]
  setCodeBlock($('hero-code'), active === 'extract'
    ? extractExample(text, schema)
    : intentExample(text, threshold))
  if (active === 'extract') {
    $('intent-start').hidden = true
    output.hidden = false
    showFields(text)
    return
  }

  highlights.replaceChildren()
  setCodeBlock($('hero-call'), intentCall(threshold))
  $('hero-question').textContent = ''
  if (loading) return promptIntent('Loading the intent model on this device…', 'loading')
  if (!text.trim()) return promptIntent('Type a request to match it to an editor command.', '')
  if (!palette) return promptIntent('Match your request to 14 editor commands. The first run downloads a 15.8 MB model.', '')
  promptIntent('Matching your request…', 'matching')
  timer = setTimeout(() => matchIntent(id), 180)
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
$('hero-reset').addEventListener('click', resetExample)
$('hero-next').addEventListener('click', () => {
  indices[active] = (indices[active] + 1) % examples[active].length
  resetExample()
})

const patterns = document.querySelectorAll('[data-setup]')
function selectPattern(button) {
  for (const item of patterns) item.setAttribute('aria-pressed', String(item === button))
  const key = button.dataset.setup
  $('setup-filename').textContent = key === 'selfHost' ? 'Terminal' : key + '.js'
  setCodeBlock($('setup-code'), SETUP_SNIPPETS[key])
}
for (const item of patterns) item.addEventListener('click', () => selectPattern(item))

$('setup-copy').addEventListener('click', e => copyText($('setup-code').dataset.raw, e.currentTarget))
$('hero-full-code-copy').addEventListener('click', e => copyText($('hero-code').dataset.raw, e.currentTarget))
$('install-copy-btn').addEventListener('click', e => copyText('npm install @rosswaycaster/funcs', e.currentTarget))
selectPattern(patterns[0])
selectFunction(tabs[0])
