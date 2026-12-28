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

const docPath = doc => doc.id === 'extract' ? '/docs' : '/docs/' + doc.id
const docs = new Map(API_DOCS.map(doc => [docPath(doc), doc]))
export const pages = new Map([
  ['/', 'site/index.html'], ['/playground', 'site/playground.html'], ['/trainer', 'site/trainer.html'],
  ...Array.from(docs, ([url, doc]) => [url, url === '/docs' ? 'site/docs.html' : 'site/api/' + doc.id + '.html'])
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

function renderDocs(html, doc) {
  const url = origin + docPath(doc)
  const title = doc.name + '() – ' + topics[doc.id] + ' | Funcs JS API'
  const sidebar = []
  let category
  for (const item of API_DOCS) {
    if (category !== item.category) {
      category = item.category
      sidebar.push('<div class="docs-cat-label">' + escapeHtml(category) + '</div>')
    }
    sidebar.push('<a class="doc-nav-btn" href="' + docPath(item) + '" data-fn="' + item.id + '"' +
      (doc === item ? ' aria-current="page"' : '') + '>' + escapeHtml(item.name) + '</a>')
  }
  const optionRows = options => options.map(([name, type, detail]) =>
    '<tr><th scope="row"><code>' + escapeHtml(name) + '</code></th><td><code>' +
    escapeHtml(type) + '</code> ' + escapeHtml(detail) + '</td></tr>').join('')
  const content = {
    'docs-sidebar-list': sidebar.join('\n'),
    'doc-title': escapeHtml(doc.name),
    'doc-badge': escapeHtml(doc.badge),
    'doc-result': '',
    'doc-tagline': escapeHtml(doc.tagline),
    'doc-filename': escapeHtml(doc.name) + '.js',
    'doc-example': highlightCode(doc.example),
    'doc-sig': escapeHtml(doc.signature),
    'doc-options-tbody': optionRows(doc.options)
  }
  if (doc.id === 'extract') {
    content['doc-tagline'] += ' <a href="#extraction-models">When to use a model ↓</a>'
    content['doc-result'] = '<p class="doc-result">Read the values in <code>fields</code>. If a required field is missing, check <code>status</code> and <code>issues</code>. Use <code>spans</code> to locate each value in the original text.</p>'
    content['model-options'] = optionRows(doc.modelOptions)
    for (const [name, source] of Object.entries({
      pull: CLI_SNIPPETS.pullAndVerify, config: CLI_SNIPPETS.configureAndPreload,
      train: CLI_SNIPPETS.train, task: CLI_SNIPPETS.task, use: CLI_SNIPPETS.use
    })) content['cli-' + name + '-code'] = highlightCode(source)
    content['specs-footprint-tbody'] = SPECS_DATA.footprint.map(([label, value]) =>
      '<tr><th scope="row">' + escapeHtml(label) + '</th><td>' + escapeHtml(value) + '</td></tr>').join('')
    const list = items => items.map(item => '<li>' + escapeHtml(item) + '</li>').join('')
    content['specs-good-fit'] = list(SPECS_DATA.goodFit)
    content['specs-escalate'] = list(SPECS_DATA.escalateToLlm)
  } else {
    // Keep the full training and deployment guides on /docs only.
    html = html.replace(/<!-- guides:start -->[\s\S]*?<!-- guides:end -->/, '')
      .replace(/<!-- models:start -->[\s\S]*?<!-- models:end -->/, '')
  }
  const meta = { title, description: doc.tagline, url }
  const schema = {
    '@context': 'https://schema.org', '@type': 'TechArticle', headline: title,
    description: doc.tagline, url, isPartOf: { '@type': 'WebSite', name: 'Funcs', url: origin + '/' }
  }
  return html.replace(/{{(title|description|url)}}/g, (_, key) => escapeHtml(meta[key]))
    .replace(/<!-- content:([\w-]+) -->/g, (_, key) => {
      if (!Object.hasOwn(content, key)) throw Error('Missing HTML for ' + key)
      return content[key]
    })
    .replace('</head>', () => '  <script type="application/ld+json">' +
      JSON.stringify(schema).replaceAll('<', '\\u003c') + '</script>\n</head>')
}

export function renderPage(route, html) {
  if (docs.has(route)) return renderDocs(html, docs.get(route))
  if (route === '/') return html.replace('<!-- setup:extract -->', () => highlightCode(SETUP_SNIPPETS.extract))
  return html
}
