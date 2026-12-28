// Local HTTP server for funcs.com (/).
// Binds strictly to 127.0.0.1 and serves only allowlisted workspace prefixes.

import { pages, renderPage, crawlFiles } from './site-pages.mjs'
import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync, watch } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const dev = process.argv.includes('--dev')
const ALLOW_PREFIXES = [
  { prefix: '/site/', dir: resolve(ROOT, 'site') },
  { prefix: '/cartridges/', dir: resolve(ROOT, 'cartridges') },
  // The site imports /dist/*.mjs. In dev, read the original ESM directly.
  { prefix: '/dist/', dir: resolve(ROOT, dev ? 'src' : 'dist') },
  { prefix: '/src/', dir: resolve(ROOT, 'src') },
  { prefix: '/types/', dir: resolve(ROOT, 'types') },
  { prefix: '/assets/', dir: resolve(ROOT, 'assets') }
]

const SITE_FUNCS_DIR = resolve(ROOT, 'site', 'funcs')
const CARTRIDGES_DIR = resolve(ROOT, 'cartridges')

const MIME_TYPES = {
  '.xml': 'application/xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.func': 'application/octet-stream',
  '.mem': 'application/octet-stream',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.d.ts': 'text/plain; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8'
}

function contentTypeFor(filePath) {
  if (filePath.endsWith('.d.ts')) return 'text/plain; charset=utf-8'
  return MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream'
}

function safeResolveUnder(baseDir, rel) {
  if (!rel || rel.endsWith('/')) return { status: 403 }
  const candidate = resolve(baseDir, rel)
  if (candidate !== baseDir && !candidate.startsWith(baseDir + sep)) {
    return { status: 403 }
  }
  if (!existsSync(candidate)) return { status: 404 }
  const st = statSync(candidate)
  if (!st.isFile()) return { status: 403 }
  return { status: 200, path: candidate }
}

function resolveFuncsMount(rel) {
  if (!rel || rel.endsWith('/')) return { status: 403 }

  // Reject path traversal before checking fallback mounts
  const siteCandidate = resolve(SITE_FUNCS_DIR, rel)
  if (siteCandidate !== SITE_FUNCS_DIR && !siteCandidate.startsWith(SITE_FUNCS_DIR + sep)) {
    return { status: 403 }
  }

  // 1. Prefer site/funcs/<file> if present
  if (existsSync(siteCandidate)) {
    const st = statSync(siteCandidate)
    if (!st.isFile()) return { status: 403 }
    return { status: 200, path: siteCandidate }
  }

  // 2. Fall back to cartridges/<file> for .func cartridges (flat filename)
  if (rel.endsWith('.func') && !rel.includes('/') && !rel.includes('\\')) {
    const cartCheck = safeResolveUnder(CARTRIDGES_DIR, rel)
    if (cartCheck.status === 200) return cartCheck
  }

  // 3. Fall back to root /models.manifest.json
  if (rel === 'models.manifest.json') {
    const manifestPath = resolve(ROOT, 'models.manifest.json')
    if (existsSync(manifestPath)) return { status: 200, path: manifestPath }
  }

  return { status: 404 }
}

function resolveAllowlistedFile(urlPathname) {
  let decoded
  try {
    decoded = decodeURIComponent(urlPathname)
  } catch {
    return { status: 400 }
  }
  if (decoded.includes('\0')) return { status: 403 }

  if (decoded === '/models.manifest.json') {
    const manifestPath = resolve(ROOT, 'models.manifest.json')
    return existsSync(manifestPath) ? { status: 200, path: manifestPath } : { status: 404 }
  }

  if (decoded.startsWith('/funcs/')) {
    return resolveFuncsMount(decoded.slice('/funcs/'.length))
  }

  for (const mount of ALLOW_PREFIXES) {
    if (decoded.startsWith(mount.prefix)) {
      return safeResolveUnder(mount.dir, decoded.slice(mount.prefix.length))
    }
  }

  return { status: 404 }
}

const portEnv = Number(process.env.PORT ?? (dev ? 4317 : 4199))
const port = Number.isInteger(portEnv) && portEnv >= 0 && portEnv <= 65535 ? portEnv : 0

const clients = new Set()
let revision = Date.now()

function watchSources() {
  let pending
  for (const dir of ['site', 'src', 'assets', 'cartridges']) {
    watch(resolve(ROOT, dir), { recursive: true }, (_, filename) => {
      if (filename && !MIME_TYPES[extname(filename).toLowerCase()]) return
      clearTimeout(pending)
      pending = setTimeout(() => {
        revision++
        for (const client of clients) client.write(`data: ${revision}\n\n`)
      }, 100)
    })
  }
}

function injectReload(html) {
  return html.replace('</body>', `<script>
    const changes = new EventSource('/__dev/reload')
    changes.onmessage = event => {
      if (event.data !== '${revision}') location.reload()
    }
  </script></body>`)
}

let expectedHost = null

const server = createServer((req, res) => {
  const send = (status, body, type = 'text/plain; charset=utf-8') => {
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY'
    })
    res.end(body)
  }

  if (expectedHost && req.headers.host !== expectedHost) {
    return send(403, 'Forbidden')
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(405, 'Method Not Allowed')
  }

  const parsed = new URL(req.url || '/', 'http://127.0.0.1')
  if (dev && parsed.pathname === '/__dev/reload' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    res.write(`data: ${revision}\n\n`)
    clients.add(res)
    res.on('close', () => clients.delete(res))
    return
  }
  if (parsed.pathname === '/favicon.ico') {
    return send(204, '', 'image/x-icon')
  }

  const route = parsed.pathname.replace(/\/$/, '') || '/'
  const file = route.slice(1)
  if (crawlFiles.has(file)) return send(200, crawlFiles.get(file), contentTypeFor(file))
  const page = pages.has(route) ? route : [...pages].find(([, dest]) => dest === file)?.[0]
  if (page) {
    const source = page.startsWith('/docs/') ? 'site/docs.html' : pages.get(page)
    const html = renderPage(page, readFileSync(resolve(ROOT, source), 'utf8'))
    return send(200, dev ? injectReload(html) : html, contentTypeFor(source))
  }

  const resolved = resolveAllowlistedFile(parsed.pathname)
  if (resolved.status !== 200) {
    return send(resolved.status, resolved.status === 403 ? 'Forbidden' : 'Not Found')
  }

  const mime = contentTypeFor(resolved.path)
  if (dev && mime.startsWith('text/html')) {
    return send(200, injectReload(readFileSync(resolved.path, 'utf8')), mime)
  }
  return send(200, readFileSync(resolved.path), mime)
})

server.on('error', error => {
  if (error.code !== 'EADDRINUSE' || !dev || process.env.PORT !== undefined) throw error
  console.warn(`Port ${port} is busy. Using a free port for this session.`)
  server.listen(0, '127.0.0.1')
})
server.once('listening', () => {
  const addr = server.address()
  expectedHost = `127.0.0.1:${addr.port}`
  if (dev) {
    watchSources()
    console.log(`Funcs dev · live reload · ${ROOT}`)
  }
  console.log(`http://${expectedHost}/`)
})
server.listen(port, '127.0.0.1')

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
    server.closeAllConnections?.()
  })
}
