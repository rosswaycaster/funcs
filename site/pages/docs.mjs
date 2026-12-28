// Synchronous examples run locally. Intent loads the model only on submit.
import { extract, intent, configure } from '/dist/index.mjs'
import {
  resolve, targets, quantities, normalizeQuantity, split, splitClauses, direction, pipe, compose
} from '/dist/core.mjs'
import { API_DOCS, ITEMS } from '/site/data/demos.mjs'
import { $, setCodeBlock, copyText, sanitizePublicObject, getSiteModelBaseUrl } from '/site/lib/ui.mjs'

const siteConfig = configure({ modelBaseUrl: getSiteModelBaseUrl(), backend: 'auto' })
const plans = ITEMS.map(({ id, name, type }) => ({ id, name, type }))
const runExample = {
  extract: text => extract(text, {
    contact: { type: 'email' },
    budget: { type: 'money', unit: 'USD' },
    dueDate: { type: 'date' }
  }),
  intent: text => intent(text, [
    { id: 'duplicate', label: 'Duplicate Selection' },
    { id: 'flatten', label: 'Flatten Image', disabled: true },
    { id: 'delete', label: 'Delete Selection' }
  ]),
  configure(text) {
    const options = JSON.parse(text)
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new Error('Enter a JSON object with configuration options.')
    }
    // Do not let an example change where the rest of this page fetches models.
    try {
      return configure(options)
    } finally {
      configure(siteConfig)
    }
  },
  resolve: text => resolve(text, plans),
  targets: text => targets(text, plans),
  quantities,
  normalizeQuantity: text => normalizeQuantity(text, $('doc-kind').value),
  split,
  splitClauses,
  direction,
  pipe: pipe(splitClauses, result => ({ ...result, count: result.clauses.length })),
  compose: compose(result => ({ ...result, first: result.clauses[0] }), splitClauses)
}

const search = $('docs-search')
const toggle = $('docs-toggle')
const input = $('doc-try-input')
const result = $('doc-try-result')
const run = $('doc-try-run')
const activeDoc = API_DOCS.find(doc => doc.id === document.querySelector('.doc-nav-btn[aria-current]').dataset.fn)
const legacyId = new URLSearchParams(location.search).get('fn')
const legacy = API_DOCS.find(doc => doc.id === legacyId)
if (legacy && location.pathname === '/docs') {
  const url = new URL(location.href)
  url.searchParams.delete('fn')
  if (legacy.id !== 'extract') url.pathname = '/docs/' + legacy.id
  location.replace(url)
}
let trySerial = 0

function filterSidebar() {
  const query = search.value.trim().toLowerCase()
  let category
  let matches = 0
  for (const node of $('docs-sidebar-list').children) {
    if (!node.dataset.fn) {
      category = node
      category.hidden = true
      continue
    }
    const doc = API_DOCS.find(item => item.id === node.dataset.fn)
    node.hidden = ![doc.name, doc.category, doc.tagline].some(str => str.toLowerCase().includes(query))
    if (!node.hidden) {
      category.hidden = false
      matches++
    }
  }
  $('docs-empty').hidden = matches > 0
}

async function runDocSandbox() {
  const serial = ++trySerial
  run.disabled = true
  if (activeDoc.tryMode === 'lazy') result.textContent = 'Running locally…'
  try {
    const value = await runExample[activeDoc.id](input.value)
    if (serial !== trySerial) return
    result.textContent = JSON.stringify(sanitizePublicObject(value), null, 2)
  } catch (err) {
    if (serial !== trySerial) return
    result.textContent = 'Error: ' + err.message
  } finally {
    if (serial === trySerial) {
      run.disabled = false
      result.scrollTop = 0
    }
  }
}

function initSandbox(doc) {
  $('doc-try-box').hidden = doc.tryMode === 'none'
  if (doc.tryMode === 'none') return
  input.value = doc.sampleInput
  $('doc-kind').hidden = doc.id !== 'normalizeQuantity'
  $('doc-kind').value = 'duration'
  run.disabled = false
  $('doc-try-mode-pill').textContent = doc.tryMode === 'lazy' ? '17.9 MB on first use' : 'Runs locally'
  if (doc.tryMode === 'sync') runDocSandbox()
  else result.textContent = 'Run to load the model and match a command.'
}

function openMobileGuide() {
  const id = location.hash.slice(1)
  if (['swift', 'kotlin', 'react-native'].includes(id) && $(id)) $(id).open = true
}
window.addEventListener('hashchange', openMobileGuide)
openMobileGuide()

function initCopyButtons() {
  for (const button of document.querySelectorAll('[data-mobile-copy], [id^="cli-"][id$="-copy"]')) {
    const block = button.closest('.code-card').querySelector('pre')
    const code = block.textContent
    if (button.hasAttribute('data-mobile-copy')) setCodeBlock(block, code)
    button.addEventListener('click', () => copyText(code, button))
  }
}

toggle.addEventListener('click', () => {
  const open = toggle.getAttribute('aria-expanded') === 'true'
  toggle.setAttribute('aria-expanded', String(!open))
  if (!open) search.focus({ preventScroll: true })
})
search.addEventListener('input', filterSidebar)
search.addEventListener('keydown', event => {
  if (event.key === 'Enter') document.querySelector('.doc-nav-btn:not([hidden])')?.click()
})
$('doc-copy').addEventListener('click', e => copyText(activeDoc.example, e.currentTarget))
input.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  if (!run.disabled) runDocSandbox()
})
$('doc-try-box').addEventListener('submit', event => {
  event.preventDefault()
  runDocSandbox()
})
$('doc-try-box').addEventListener('input', () => {
  if (activeDoc.tryMode === 'sync') return runDocSandbox()
  ++trySerial
  run.disabled = false
  result.textContent = 'Run to match this request.'
})
initSandbox(activeDoc)
initCopyButtons()
