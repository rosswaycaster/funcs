// Local HTTP server for funcs.com (/).
// Binds strictly to 127.0.0.1 and serves only allowlisted workspace prefixes.

import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const ALLOW_PREFIXES = [
  { prefix: '/site/', dir: resolve(ROOT, 'site') },
  { prefix: '/cartridges/', dir: resolve(ROOT, 'cartridges') },
  { prefix: '/dist/', dir: resolve(ROOT, 'dist') },
  { prefix: '/src/', dir: resolve(ROOT, 'src') },
  { prefix: '/types/', dir: resolve(ROOT, 'types') },
  { prefix: '/assets/', dir: resolve(ROOT, 'assets') }
]

const SITE_FUNCS_DIR = resolve(ROOT, 'site', 'funcs')
const CARTRIDGES_DIR = resolve(ROOT, 'cartridges')

const MIME_TYPES = {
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

const CLEAN_HTML_ROUTES = {
  '/': 'index.html',
  '/playground': 'playground.html',
  '/playground/': 'playground.html',
  '/docs': 'docs.html',
  '/docs/': 'docs.html'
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

  if (Object.hasOwn(CLEAN_HTML_ROUTES, decoded)) {
    const htmlPath = resolve(ROOT, 'site', CLEAN_HTML_ROUTES[decoded])
    return existsSync(htmlPath) ? { status: 200, path: htmlPath } : { status: 404 }
  }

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

const portEnv = process.env.PORT !== undefined ? Number(process.env.PORT) : 4199
const port = Number.isInteger(portEnv) && portEnv >= 0 && portEnv <= 65535 ? portEnv : 0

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
  if (parsed.pathname === '/favicon.ico') {
    return send(204, '', 'image/x-icon')
  }

  const resolved = resolveAllowlistedFile(parsed.pathname)
  if (resolved.status !== 200) {
    return send(resolved.status, resolved.status === 403 ? 'Forbidden' : 'Not Found')
  }

  const data = readFileSync(resolved.path)
  const mime = contentTypeFor(resolved.path)
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY'
  })
  if (req.method === 'HEAD') return res.end()
  return res.end(data)
})

server.listen(port, '127.0.0.1', () => {
  const addr = server.address()
  expectedHost = `127.0.0.1:${addr.port}`
  console.log(`http://${expectedHost}/`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
    server.closeAllConnections?.()
  })
}
