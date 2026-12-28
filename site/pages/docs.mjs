// Synchronous examples run locally. Intent loads the model only on submit.
import { extract, intent, configure } from '/dist/index.mjs'
import {
  resolve, targets, quantities, normalizeQuantity, split, splitClauses, direction, pipe, compose
} from '/dist/core.mjs'
import { API_DOCS, ITEMS, CLI_SNIPPETS, SPECS_DATA } from '/site/data/demos.mjs'
import { $, escapeHtml, setCodeBlock, copyText, sanitizePublicObject, getSiteModelBaseUrl } from '/site/lib/ui.mjs'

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
let activeDoc
let trySerial = 0

function renderSidebar() {
  const container = $('docs-sidebar-list')
  container.replaceChildren()
  const query = search.value.trim().toLowerCase()
  let category
  for (const doc of API_DOCS) {
    if (![doc.name, doc.category, doc.tagline].some(str => str.toLowerCase().includes(query))) continue
    if (category !== doc.category) {
      category = doc.category
      const heading = document.createElement('div')
      heading.className = 'docs-cat-label'
      heading.textContent = category
      container.append(heading)
    }
    const link = document.createElement('a')
    link.className = 'doc-nav-btn'
    link.href = '?fn=' + doc.id
    link.dataset.fn = doc.id
    link.textContent = doc.name
    if (doc === activeDoc) link.setAttribute('aria-current', 'page')
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      if (doc !== activeDoc) history.pushState(null, '', link.href)
      toggle.setAttribute('aria-expanded', 'false')
      search.value = ''
      selectDoc(doc)
      $('doc-title').focus({ preventScroll: true })
      if ($('docs-content').getBoundingClientRect().top < 80) {
        $('docs-content').scrollIntoView({ behavior: 'instant' })
      }
    })
    container.append(link)
  }
  if (!container.childElementCount) {
    container.innerHTML = '<p role="status">No functions found.</p>'
  }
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

function selectDoc(doc) {
  ++trySerial
  activeDoc = doc
  renderSidebar()
  document.title = doc.name + '() · API reference — funcs'
  $('doc-title').textContent = doc.name
  $('doc-badge').textContent = doc.badge
  $('doc-tagline').textContent = doc.tagline
  $('doc-filename').textContent = doc.name + '.js'
  setCodeBlock($('doc-example'), doc.example)
  $('doc-sig').textContent = doc.signature
  $('doc-options-tbody').innerHTML = doc.options.map(([name, type, description]) =>
    `<tr><th scope="row"><code>${escapeHtml(name)}</code></th>
      <td><code>${escapeHtml(type)}</code> ${escapeHtml(description)}</td></tr>`
  ).join('')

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

function readLocation() {
  const id = new URLSearchParams(location.search).get('fn')
  const doc = API_DOCS.find(entry => entry.id === id) || API_DOCS[0]
  if (doc !== activeDoc) selectDoc(doc)
}

function openMobileGuide() {
  const id = location.hash.slice(1)
  if (['swift', 'kotlin', 'react-native'].includes(id)) $(id).open = true
}
window.addEventListener('hashchange', openMobileGuide)
openMobileGuide()

function initCliAndSpecs() {
  for (const button of document.querySelectorAll('[data-mobile-copy]')) {
    const block = button.closest('.code-card').querySelector('pre')
    const code = block.textContent
    setCodeBlock(block, code)
    button.addEventListener('click', () => copyText(code, button))
  }
  for (const [id, source] of Object.entries({
    pull: CLI_SNIPPETS.pullAndVerify, config: CLI_SNIPPETS.configureAndPreload,
    train: CLI_SNIPPETS.train, task: CLI_SNIPPETS.task, use: CLI_SNIPPETS.use
  })) {
    setCodeBlock($('cli-' + id + '-code'), source)
    $('cli-' + id + '-copy').addEventListener('click', e => copyText(source, e.currentTarget))
  }
  $('specs-footprint-tbody').innerHTML = SPECS_DATA.footprint.map(([label, value]) =>
    `<tr><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`
  ).join('')
  $('specs-good-fit').innerHTML = SPECS_DATA.goodFit.map(item => `<li>${escapeHtml(item)}</li>`).join('')
  $('specs-escalate').innerHTML = SPECS_DATA.escalateToLlm.map(item => `<li>${escapeHtml(item)}</li>`).join('')
}

toggle.addEventListener('click', () => {
  const open = toggle.getAttribute('aria-expanded') === 'true'
  toggle.setAttribute('aria-expanded', String(!open))
  if (!open) search.focus({ preventScroll: true })
})
search.addEventListener('input', renderSidebar)
search.addEventListener('keydown', event => {
  if (event.key === 'Enter') document.querySelector('.doc-nav-btn')?.click()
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
window.addEventListener('popstate', readLocation)
readLocation()
initCliAndSpecs()
