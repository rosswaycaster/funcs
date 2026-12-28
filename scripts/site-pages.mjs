// Generate public URLs and the HTML a visitor receives before JavaScript runs.
import { API_DOCS, CLI_SNIPPETS, SETUP_SNIPPETS, SPECS_DATA } from '../site/data/demos.mjs'
import { escapeHtml, highlightCode } from '../site/lib/ui.mjs'

const origin = 'https://funcs.com'
const topics = {
  extract: 'Extract structured data from text',
  intent: 'Match text to app commands',
  configure: 'Configure local models and caching',
  preload: 'Load and verify models in advance',
  resolve: 'Identify a selected item by name',
  targets: 'Select multiple items from text',
  quantities: 'Parse amounts, durations and percentages',
  normalizeQuantity: 'Convert text to values and units',
  split: 'Split multi-step instructions',
  splitClauses: 'Parse commands into clauses',
  direction: 'Parse directions, distances and angles',
  pipe: 'Chain functions from left to right',
  compose: 'Compose functions from right to left'
}

const overview = {
  name: 'Getting started', title: 'Getting started and API overview',
  description: 'Install Funcs, run a JavaScript example and explore the API for extracting fields, matching commands and parsing text in Node.js and the browser.'
}
const guides = {
  cartridges: {
    name: 'Cartridges', title: 'Use and train Cartridges',
    description: 'Try a prebuilt Funcs Cartridge or train one on your own examples with the browser Trainer or CLI. Learn how to test it on new messages.'
  },
  memories: {
    name: 'Memories', title: 'Memories – Teach commands and save field corrections',
    description: 'Teach Funcs a new phrase or correct a field without retraining. Run JavaScript examples to save, restore and clear corrections on your device.'
  },
  offline: {
    name: 'Offline setup', title: 'Self-hosting and offline setup',
    description: 'Download and verify Funcs models, serve them from your own app and configure local paths and caching for offline use.'
  },
  mobile: {
    name: 'Mobile', title: 'On-device extraction and command matching for iOS and Android',
    description: 'Set up Funcs in React Native, Swift or Kotlin. Bundle models for offline use, extract fields, match commands and save corrections on the device.'
  },
  specs: {
    name: 'Specs', title: 'Model sizes and runtime specifications',
    description: 'Compare Funcs model and Cartridge sizes, check runtime requirements and decide when to use local extraction or ask for clarification.'
  }
}
const apiRoutes = API_DOCS.map(doc => ['/docs/' + doc.id, doc])
const docs = new Map([
  ['/docs', overview],
  ...apiRoutes.filter(([, doc]) => doc.category === 'Primary API'),
  ...Object.entries(guides).map(([slug, guide]) => ['/docs/' + slug, guide]),
  ...apiRoutes.filter(([, doc]) => doc.category !== 'Primary API')
])
export const pages = new Map([
  ['/', 'site/index.html'], ['/playground', 'site/playground.html'], ['/trainer', 'site/trainer.html'],
  ...Array.from(docs.keys(), path => [path, path === '/docs' ? 'site/docs.html' : 'site/api/' + path.slice('/docs/'.length) + '.html'])
])

export const crawlFiles = new Map([
  ['robots.txt', 'User-agent: *\nAllow: /\n\nSitemap: ' + origin + '/sitemap.xml\n'],
  ['sitemap.xml', [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...Array.from(pages.keys(), url => '  <url><loc>' + origin + url + '</loc></url>'),
    '</urlset>\n'
  ].join('\n')]
])

function renderDocs(html, route) {
  const doc = docs.get(route)
  const url = origin + route
  const title = doc.id ? doc.name + '() – ' + topics[doc.id] + ' | Funcs JS API' : doc.title + ' | Funcs Docs'
  const description = doc.tagline ?? doc.description
  const view = doc.id ? 'reference' : doc === overview ? 'overview' : route.slice('/docs/'.length)
  html = html.replace(/<!-- page:(\w+) -->([\s\S]*?)<!-- endpage -->/g, (_, page, body) => page === view ? body : '')
  if (doc.id !== 'extract') html = html.replace(/<!-- models:start -->[\s\S]*?<!-- models:end -->/, '')

  const sidebar = []
  let category
  for (const [path, item] of docs) {
    const group = item.category ?? (item === overview ? null : 'Guides')
    if (group && group !== category) {
      category = group
      sidebar.push('<div class="docs-cat-label">' + escapeHtml(group) + '</div>')
    }
    const fn = item.id ? ' data-fn="' + item.id + '"' : ''
    sidebar.push('<a class="doc-nav-btn" href="' + path + '"' + fn +
      (path === route ? ' aria-current="page"' : '') + '>' + escapeHtml(item.name) + '</a>')
  }
  const content = { 'docs-sidebar-list': sidebar.join('\n') }
  if (doc === overview) {
    content['first-example'] = highlightCode(SETUP_SNIPPETS.extract)
    content['first-command'] = highlightCode(SETUP_SNIPPETS.intent)
    const groups = Object.groupBy(API_DOCS, item => item.category)
    content['api-list'] = Object.entries(groups).map(([group, items]) => {
      const rows = items.map(item =>
        '<li><a href="/docs/' + item.id + '"><code>' + escapeHtml(item.name) + '()</code><span>' +
        escapeHtml(topics[item.id]) + '</span></a></li>').join('\n')
      const source = group === 'Core utilities' ? '@rosswaycaster/funcs/core' : '@rosswaycaster/funcs'
      return '<h3>' + escapeHtml(group) + '</h3><code>' + source + '</code><ul>' + rows + '</ul>'
    }).join('\n')
  }
  if (doc.id) {
    const optionRows = options => options.map(([name, type, detail]) =>
      '<tr><th scope="row"><code>' + escapeHtml(name) + '</code></th><td><code>' +
      escapeHtml(type) + '</code> ' + escapeHtml(detail) + '</td></tr>').join('')
    Object.assign(content, {
      'doc-title': escapeHtml(doc.name),
      'doc-badge': escapeHtml(doc.badge),
      'doc-result': '',
      'doc-tagline': escapeHtml(doc.tagline),
      'doc-filename': escapeHtml(doc.name) + '.js',
      'doc-example': highlightCode(doc.example),
      'doc-sig': escapeHtml(doc.signature),
      'doc-options-tbody': optionRows(doc.options)
    })
    if (doc.id === 'extract') {
      content['doc-tagline'] += ' <a href="#extraction-models">When to use a model ↓</a>'
      content['doc-result'] = '<p class="doc-result">Read the values in <code>fields</code>. If a required field is missing, check <code>status</code> and <code>issues</code>. Use <code>spans</code> to locate each value in the original text.</p>'
      content['model-options'] = optionRows(doc.modelOptions)
    }
    if (doc.id === 'intent') {
      content['doc-result'] = '<p class="doc-result">Before acting, check for <code>status: "resolved"</code> and <code>route: "act"</code>. For <code>unavailable</code>, explain why the command is disabled. For <code>unknown</code> or <code>escalate</code>, ask for clarification or use your app’s fallback.</p>' +
        '<p class="doc-result">For repeated requests, <a href="/docs/memories">teach a phrase</a> with <code>intent.create()</code>. For iOS or Android, see <a href="/docs/mobile#mobile-commands">mobile command matching</a>.</p>'
    }
  }
  if (doc === guides.cartridges) content['prebuilt-example'] = highlightCode(SETUP_SNIPPETS.prebuiltInvoice)
  if (doc === guides.memories) content['memory-intent'] = highlightCode(SETUP_SNIPPETS.memory)
  if (doc === guides.offline) {
    content['offline-node'] = highlightCode(CLI_SNIPPETS.node)
  }
  if (doc === guides.cartridges || doc === guides.offline) {
    for (const [name, source] of Object.entries({
      pull: CLI_SNIPPETS.pullAndVerify, config: CLI_SNIPPETS.browser,
      train: CLI_SNIPPETS.train, task: CLI_SNIPPETS.task, use: CLI_SNIPPETS.use
    })) content['cli-' + name + '-code'] = highlightCode(source)
  }
  if (doc === guides.specs) {
    content['specs-footprint-tbody'] = SPECS_DATA.footprint.map(([label, value, href]) => {
      const name = escapeHtml(label)
      const heading = href ? '<a href="' + escapeHtml(href) + '">' + name + '</a>' : name
      return '<tr><th scope="row">' + heading + '</th><td>' + escapeHtml(value) + '</td></tr>'
    }).join('')
    const list = items => items.map(item => '<li>' + escapeHtml(item) + '</li>').join('')
    content['specs-good-fit'] = list(SPECS_DATA.goodFit)
    content['specs-escalate'] = list(SPECS_DATA.escalateToLlm)
  }
  const meta = { title, description, url, type: doc === overview ? 'website' : 'article' }
  const schema = {
    '@context': 'https://schema.org', '@type': doc === overview ? 'CollectionPage' : 'TechArticle',
    name: title, description, url, isPartOf: { '@type': 'WebSite', name: 'Funcs', url: origin + '/' }
  }
  return html.replace(/{{(title|description|url|type)}}/g, (_, key) => escapeHtml(meta[key]))
    .replace(/<!-- content:([\w-]+) -->/g, (_, key) => {
      if (!Object.hasOwn(content, key)) throw Error('Missing HTML for ' + key)
      return content[key]
    })
    .replace('</head>', () => '  <script type="application/ld+json">' +
      JSON.stringify(schema).replaceAll('<', '\\u003c') + '</script>\n</head>')
}

export function renderPage(route, html) {
  if (docs.has(route)) return renderDocs(html, route)
  if (route === '/') return html.replace('<!-- setup:extract -->', () => highlightCode(SETUP_SNIPPETS.extract))
  return html
}
