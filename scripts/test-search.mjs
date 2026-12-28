// Check the production output directly, without a DOM or client-side navigation.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageSite } from './stage-site.mjs'
import { API_DOCS } from '../site/data/demos.mjs'
import { escapeHtml, highlightCode } from '../site/lib/ui.mjs'
import { pages } from './site-pages.mjs'

const output = mkdtempSync(join(tmpdir(), 'funcs-search-'))
const read = file => readFileSync(join(output, file), 'utf8')
const origin = 'https://funcs.com'
try {
  stageSite(output)
  const urls = [...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1])
  assert.match(read('robots.txt'), /^Sitemap: https:\/\/funcs\.com\/sitemap\.xml$/m)
  assert.deepEqual(urls, [...pages.keys()].map(route => origin + route))
  assert.equal(pages.size, 3 + API_DOCS.length)
  const titles = new Set()
  const descriptions = new Set()
  let docsHeader
  for (const [route, file] of pages) {
    const html = read(file)
    const title = html.match(/<title>(.+?)<\/title>/)?.[1]
    const description = html.match(/<meta name="description" content="(.+?)">/)?.[1]
    assert.ok(title && description && !titles.has(title) && !descriptions.has(description), route)
    titles.add(title)
    descriptions.add(description)
    assert.doesNotMatch(html, /{{\w+}}|<!-- content:|undefined \| Funcs|noindex/)
    assert.equal(html.match(/<h1\b/g)?.length, 1, route)
    assert.ok(html.includes('<link rel="canonical" href="' + origin + route + '">'), route)
    assert.ok(html.includes('property="og:url" content="' + origin + route + '"'), route)
    assert.ok(html.includes('property="og:title" content="' + title + '"'), route)
    assert.ok(html.includes('name="twitter:description" content="' + description + '"'), route)
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/)[1])
    assert.equal(data['@graph']?.[0]?.url ?? data.url, origin + route)
    if (route.startsWith('/docs')) {
      const header = html.match(/<div class="docs-heading" id="api">[\s\S]+?(?=<div class="docs-shell">)/)?.[0]
      assert.ok(header?.includes('<h1 class="page-title">API reference</h1>'), route)
      docsHeader ??= header
      assert.equal(header, docsHeader, 'Keep navigation and installation consistent on ' + route)
      assert.equal(html.includes('id="extraction-models"'), route === '/docs', route)
      const doc = API_DOCS.find(item => item.id === (route.split('/')[2] || 'extract'))
      assert.ok(html.includes('href="' + route + '" data-fn="' + doc.id + '" aria-current="page"'))
      assert.ok(html.includes('id="doc-sig">' + escapeHtml(doc.signature) + '</pre>'), route)
      assert.ok(html.includes('id="doc-example">' + highlightCode(doc.example) + '</pre>'), route)
      assert.ok(html.includes('id="doc-options-tbody"><tr>'), route)
      assert.equal(html.match(/class="doc-nav-btn"/g)?.length, API_DOCS.length)
    }
  }
  console.log('Verified ' + pages.size + ' public pages, metadata, static API reference and sitemap.')
} finally {
  rmSync(output, { recursive: true, force: true })
}
