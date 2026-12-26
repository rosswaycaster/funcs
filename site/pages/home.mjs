// Landing page controller for funcs.com (/).
// Zero initial WASM or model fetches: runs only synchronous extract() on boot;
// intent.create() loads lazily only when the user clicks #hero-intent-run.

import {
  extract,
  intent,
  configure
} from '/dist/index.mjs'
import {
  HERO_DEMOS,
  PALETTE_COMMANDS,
  COMPARE_BEFORE,
  COMPARE_AFTER,
  SETUP_SNIPPETS
} from '/site/data/demos.mjs'
import {
  $,
  escapeHtml,
  setCodeBlock,
  copyText,
  renderSpanHighlights,
  getSiteModelBaseUrl,
  wireInstallCopyButtons
} from '/site/lib/ui.mjs'

configure({ modelBaseUrl: getSiteModelBaseUrl(), backend: 'auto' })

let activeHeroTab = 'extract'
let activeHeroView = 'live'
let activeSetupKey = 'zeroConfig'

let heroPalette = null
let heroIntentLast = null
let heroIntentBusy = false

function renderHeroIntentPreview() {
  const previewCmds = PALETTE_COMMANDS.slice(0, 5)
  const matched = heroIntentLast?.status === 'resolved'
    ? (heroIntentLast.value ?? (Number.isInteger(heroIntentLast.index) ? PALETTE_COMMANDS[heroIntentLast.index]?.label : null))
    : null
  const blocked = heroIntentLast?.status === 'unavailable' && Number.isInteger(heroIntentLast.blocked)
    ? PALETTE_COMMANDS[heroIntentLast.blocked]?.label
    : null

  const chips = previewCmds.map(cmd => {
    let tone = 'span-tone-2'
    let tag = cmd.disabled ? 'disabled' : (cmd.shortcut || 'action')
    if (matched && cmd.label === matched) {
      tone = 'span-tone-1'
      tag = 'matched'
    } else if (blocked && cmd.label === blocked) {
      tone = 'span-tone-3'
      tag = 'blocked'
    }
    return `<mark class="span-hit ${tone}">${escapeHtml(cmd.label)}<span class="span-key">${escapeHtml(tag)}</span></mark>`
  }).join(' ')

  return `<div><strong>Query:</strong> ${escapeHtml(HERO_DEMOS.intent.input)}</div><div style="margin-top: 8px; display: flex; flex-wrap: wrap; gap: 6px;">${chips}</div>`
}

function renderHeroTab() {
  const demo = HERO_DEMOS[activeHeroTab] || HERO_DEMOS.extract

  for (const btn of document.querySelectorAll('[data-hero-tab]')) {
    btn.setAttribute('aria-selected', String(btn.dataset.heroTab === activeHeroTab))
  }
  for (const btn of document.querySelectorAll('[data-hero-view]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.heroView === activeHeroView))
  }

  $('hero-live-panel').hidden = activeHeroView !== 'live'
  $('hero-full-code').hidden = activeHeroView !== 'code'

  $('hero-input-label').textContent = demo.inputLabel
  $('hero-intent-run').hidden = activeHeroTab !== 'intent'
  $('hero-full-code-name').textContent = demo.filename
  setCodeBlock($('hero-code'), demo.codeSnippet)
  setCodeBlock($('hero-full-code-pre'), demo.fullCode)

  const spansEl = $('hero-spans')
  const jsonEl = $('hero-json')
  const statusPill = $('hero-status-pill')

  if (activeHeroTab === 'extract') {
    const res = extract(demo.input, demo.schema)
    const hl = renderSpanHighlights(demo.input, res.spans)
    spansEl.innerHTML = hl.html
    statusPill.textContent = res.status
    statusPill.dataset.tone = res.status === 'resolved' ? 'ok' : 'warn'
    jsonEl.textContent = JSON.stringify({
      status: res.status,
      fields: res.fields,
      issues: res.issues
    }, null, 2)
    return
  }

  // Intent tab: render static command list without loading WASM until user clicks #hero-intent-run
  spansEl.innerHTML = renderHeroIntentPreview()
  if (heroIntentLast) {
    const matched = heroIntentLast.status === 'resolved'
      ? (heroIntentLast.value ?? (Number.isInteger(heroIntentLast.index) ? PALETTE_COMMANDS[heroIntentLast.index]?.label : null))
      : null
    const blocked = heroIntentLast.status === 'unavailable' && Number.isInteger(heroIntentLast.blocked)
      ? PALETTE_COMMANDS[heroIntentLast.blocked]?.label
      : null
    statusPill.textContent = heroIntentLast.status
    statusPill.dataset.tone = heroIntentLast.status === 'resolved' ? 'ok' : 'warn'
    jsonEl.textContent = JSON.stringify({
      status: heroIntentLast.status,
      route: heroIntentLast.route,
      value: matched ?? blocked ?? null,
      id: heroIntentLast.id ?? null,
      index: heroIntentLast.index ?? null,
      confidence: heroIntentLast.confidence ?? null
    }, null, 2)
  } else {
    statusPill.textContent = 'lazy · click Run'
    delete statusPill.dataset.tone
    jsonEl.textContent = JSON.stringify({
      status: 'lazy',
      cartridge: '/cartridges/editor.func',
      commandsLoaded: PALETTE_COMMANDS.length,
      note: 'Click "Run intent" to load intent.base.func + editor.func locally.'
    }, null, 2)
  }
}

async function runHeroIntent() {
  if (heroIntentBusy) return
  heroIntentBusy = true
  const runBtn = $('hero-intent-run')
  const statusPill = $('hero-status-pill')
  const jsonEl = $('hero-json')
  const prevText = runBtn.textContent
  runBtn.disabled = true
  runBtn.textContent = 'Loading…'
  statusPill.textContent = 'loading'
  delete statusPill.dataset.tone
  jsonEl.textContent = JSON.stringify({
    status: 'loading',
    note: 'Loading intent.base.func + /cartridges/editor.func locally…'
  }, null, 2)

  try {
    if (!heroPalette) {
      heroPalette = await intent.create(PALETTE_COMMANDS, {
        cartridge: '/cartridges/editor.func',
        escalateBelow: 0.7
      })
    }
    heroIntentLast = await heroPalette.run(HERO_DEMOS.intent.input)
  } catch (err) {
    statusPill.textContent = 'error'
    statusPill.dataset.tone = 'warn'
    jsonEl.textContent = JSON.stringify({ status: 'error', message: err.message }, null, 2)
    runBtn.disabled = false
    runBtn.textContent = prevText
    heroIntentBusy = false
    return
  }

  runBtn.disabled = false
  runBtn.textContent = prevText
  heroIntentBusy = false
  if (activeHeroTab === 'intent') {
    renderHeroTab()
  }
}

function showSetup(key) {
  activeSetupKey = key
  for (const btn of document.querySelectorAll('#setup-tabs button[data-setup]')) {
    btn.setAttribute('aria-selected', String(btn.dataset.setup === key))
  }
  setCodeBlock($('setup-code'), SETUP_SNIPPETS[key] || SETUP_SNIPPETS.zeroConfig)
}

function boot() {
  wireInstallCopyButtons()

  for (const btn of document.querySelectorAll('[data-hero-tab]')) {
    btn.addEventListener('click', () => {
      activeHeroTab = btn.dataset.heroTab
      renderHeroTab()
    })
  }

  for (const btn of document.querySelectorAll('[data-hero-view]')) {
    btn.addEventListener('click', () => {
      activeHeroView = btn.dataset.heroView
      renderHeroTab()
    })
  }

  $('hero-intent-run')?.addEventListener('click', () => {
    runHeroIntent()
  })

  $('hero-full-code-copy')?.addEventListener('click', () => {
    copyText($('hero-full-code-pre').dataset.raw || '', $('hero-full-code-copy'))
  })

  setCodeBlock($('compare-before'), COMPARE_BEFORE)
  setCodeBlock($('compare-after'), COMPARE_AFTER)

  for (const btn of document.querySelectorAll('#setup-tabs button[data-setup]')) {
    btn.addEventListener('click', () => showSetup(btn.dataset.setup))
  }
  $('setup-copy')?.addEventListener('click', () => {
    copyText(SETUP_SNIPPETS[activeSetupKey] || '', $('setup-copy'))
  })

  showSetup('zeroConfig')
  renderHeroTab()
}

boot()
