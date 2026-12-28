// Check the production output directly, without a DOM or client-side navigation.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageSite } from './stage-site.mjs'
import { API_DOCS } from '../site/data/demos.mjs'
import { escapeHtml, highlightCode } from '../site/lib/ui.mjs'
import { pages } from './site-pages.mjs'
import * as primary from '../dist/index.mjs'
import * as core from '../dist/core.mjs'

const output = mkdtempSync(join(tmpdir(), 'funcs-search-'))
const read = file => readFileSync(join(output, file), 'utf8')
const origin = 'https://funcs.com'
try {
  stageSite(output)
  const image = readFileSync(join(output, 'site/brand/og-image.png'))
  const version = createHash('sha256').update(image).digest('hex').slice(0, 12)
  const imageUrl = origin + '/site/brand/og-image.png?v=' + version
  const packageName = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).name
  // Compare the reference with the built package, independently of the navigation.
  for (const [category, api] of [['Primary API', primary], ['Core utilities', core]]) {
    const documented = API_DOCS.filter(doc => doc.category === category).map(doc => doc.id)
    const exported = Object.keys(api).filter(name => typeof api[name] === 'function')
    assert.deepEqual(documented.sort(), exported.sort(), category + ' reference is out of sync')
  }
  const urls = [...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1])
  assert.match(read('robots.txt'), /^Sitemap: https:\/\/funcs\.com\/sitemap\.xml$/m)
  assert.deepEqual(urls, [...pages.keys()].map(route => origin + route))
  assert.equal(pages.size, 9 + API_DOCS.length)
  const titles = new Set()
  const descriptions = new Set()
  const redirects = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url))).redirects
  const guideIds = { cartridges: 'training', memories: 'memory', offline: 'cli', mobile: 'mobile', specs: 'specs' }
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
    for (const tag of ['property="og:image', 'name="twitter:image']) {
      assert.ok(html.includes(tag + '" content="' + imageUrl + '"'), route + ': stale social image URL')
      const alt = html.split(tag + ':alt" content="')[1]?.split('"')[0]
      assert.ok(alt?.includes('npm install ' + packageName), route + ': wrong package in social image description')
    }
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/)[1])
    assert.equal(data['@graph']?.[0]?.url ?? data.url, origin + route)
    if (route.startsWith('/docs')) {
      assert.ok(!redirects.some(rule => rule.source === route), route)
      const sidebar = html.match(/<nav id="docs-sidebar-list"[^>]*>([\s\S]*?)<\/nav>/)[1]
      const groups = [...sidebar.matchAll(/class="docs-cat-label">([^<]+)/g)].map(match => match[1])
      assert.deepEqual(groups, ['Primary API', 'Guides', 'Core utilities'], route)
      const links = [...sidebar.matchAll(/href="([^"]+)"([^>]*)>/g)]
      const guideLinks = links.filter(link => !link[2].includes('data-fn') && link[1] !== '/docs')
      assert.deepEqual(guideLinks.map(link => link[1]), Object.keys(guideIds).map(slug => '/docs/' + slug))
      assert.deepEqual(links.map(link => link[1]), [...pages.keys()].filter(path => path.startsWith('/docs')))
      assert.deepEqual(links.filter(link => link[2].includes('aria-current="page"')).map(link => link[1]), [route])
      assert.equal(html.includes('id="extraction-models"'), route === '/docs/extract', route)
      assert.equal(html.includes('id="overview"'), route === '/docs', route)
      if (route === '/docs') {
        assert.equal(data['@type'], 'CollectionPage')
        assert.ok(html.includes('npm install @rosswaycaster/funcs'))
        assert.match(html, /id="overview"[\s\S]*href="\/docs\/mobile"/)
        assert.ok(html.includes('id="first-command"'))
        const list = html.match(/<div id="api-list">([\s\S]*?)<\/div>/)[1]
        for (const fn of API_DOCS) assert.ok(list.includes('href="/docs/' + fn.id + '"'))
        continue
      }
      assert.equal(data['@type'], 'TechArticle')
      const slug = route.split('/')[2]
      if (guideIds[slug]) {
        assert.ok(html.includes('id="' + guideIds[slug] + '"'), route)
        assert.ok(!html.includes('id="doc-try-box"'), route)
        if (slug === 'cartridges') {
          for (const id of ['train-fields', 'train-commands']) assert.ok(html.includes('id="' + id + '"'))
          for (const url of ['/trainer', '/trainer#intent']) assert.ok(html.includes('href="' + url + '"'))
          assert.ok(html.includes('npx funcs train init calls.json --intent'))
        }
        if (slug === 'specs') {
          const table = html.match(/<tbody id="specs-footprint-tbody">([\s\S]*?)<\/tbody>/)[1]
          const mobile = table.match(/<a href="\/docs\/mobile">Mobile<\/a><\/th><td>(.*?)<\/td>/)?.[1]
          for (const platform of ['React Native', 'Swift', 'iOS', 'Kotlin', 'Android']) {
            assert.ok(mobile?.includes(platform), 'Missing runtime in Specs: ' + platform)
          }
        }
        continue
      }
      const doc = API_DOCS.find(item => item.id === slug)
      assert.ok(html.includes('href="' + route + '" data-fn="' + doc.id + '" aria-current="page"'))
      assert.ok(html.includes('id="doc-sig">' + escapeHtml(doc.signature) + '</pre>'), route)
      assert.ok(html.includes('id="doc-example">' + highlightCode(doc.example) + '</pre>'), route)
      assert.ok(html.includes('id="doc-options-tbody"><tr>'), route)
      assert.equal(html.match(/ data-fn=/g)?.length, API_DOCS.length)
    }
  }
  console.log('Verified ' + pages.size + ' public pages, metadata, static API reference and sitemap.')
} finally {
  rmSync(output, { recursive: true, force: true })
}
