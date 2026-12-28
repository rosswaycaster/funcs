#!/usr/bin/env node
/**
 * Black-box v0.1 Acceptance & Regression Test Suite for Funcs (`SPEC.md` §9).
 *
 * Covers:
 *   1. Cleanliness, source formatting, zero-node/ORT/jargon guards, build & tarball (< 150 KB)
 *   2. Sync extract() + funcs/core deterministic tests (< 1 ms, 0 WASM loads, TypeError & pollution guards)
 *   3. WASM kernel checks (0 host imports, FLAG_EMBED_ONLY, verifyGolden <= 1e-4, 500-call 0 B growth)
 *   4. .mem.func (FMEM v1) f32/int8 round-trip, constant size, ||A_t||_op <= 1.0, tamper rejection
 *   5. 2-mirror HTTP failover (HF <-> GitHub Releases), browser GH skip, cache eviction, air-gapped modelDir, vercel.json
 *   6. extract.create() (booking/invoice/support, UTF-16 spans, .learn(), swapCartridge < 2 ms, v1/webgpu reject)
 *   7. intent() & intent.create() (editor/commerce, disabled union, escalateBelow, retraction, negation, exclusions, .learn(), v2 reject)
 *   8. CLI (bin/funcs.mjs pull single/multi-tier, inspect, verify)
 *   9. All 3 examples/*.mjs offline execution
 *  10. scripts/stage-release-assets.mjs against temp mock --source / --cache fixtures
 */

import './test-extract-recovery.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stageSite } from './stage-site.mjs'
import { pages } from './site-pages.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

// Embedded schemas matching cartridges/{booking,invoice,support}.func (self-contained, no external repo dependency)
const BOOKING_SCHEMA = {
  orderId: { type: 'string', description: 'booking, shipment, or order identifier', aliases: ['booking id', 'order #', 'shipment id'], required: true },
  customer: { type: 'string', description: 'customer or recipient name for the order or booking', aliases: ['recipient', 'client', 'customer name'], required: true },
  actionType: { type: 'enum', values: ['create', 'update', 'reschedule', 'reroute', 'cancel', 'expedite'], description: 'requested logistics or booking modification action', aliases: ['action'], required: true },
  destination: {
    type: 'object',
    description: 'delivery or destination address city and postal code',
    properties: {
      city: { type: 'string', description: 'destination city name' },
      postalCode: { type: 'string', description: 'destination ZIP or postal code', aliases: ['zip', 'postcode'] }
    }
  },
  scheduledDate: { type: 'date', description: 'scheduled delivery, pickup, or booking date', aliases: ['delivery date', 'date'] },
  priority: { type: 'boolean', description: 'whether priority or rush handling is requested', aliases: ['rush', 'urgent', 'expedited'] },
  items: {
    type: 'array',
    description: 'line items in the shipment or booking modification',
    items: {
      type: 'object',
      properties: {
        sku: { type: 'string', description: 'product SKU code' },
        itemName: { type: 'string', description: 'product or item name' },
        quantity: { type: 'number', description: 'item quantity' },
        action: { type: 'enum', values: ['add', 'remove', 'update', 'keep'], description: 'item-level modification action' }
      }
    }
  },
  specialInstructions: { type: 'string', description: 'special delivery, handling, or dock instructions', aliases: ['instructions', 'delivery notes'], nullable: true }
}

const INVOICE_SCHEMA = {
  vendor: { type: 'string', description: 'merchant, supplier, or vendor company name issuing the invoice or receipt', aliases: ['merchant', 'supplier', 'biller', 'from'], required: true },
  invoiceNumber: { type: 'string', description: 'unique invoice or receipt identifier or number', aliases: ['invoice id', 'invoice #', 'receipt number', 'inv'], required: true },
  currency: { type: 'enum', values: ['USD', 'EUR', 'GBP', 'CAD', 'JPY'], description: 'three-letter ISO currency code for monetary amounts' },
  subtotal: { type: 'money', description: 'pre-tax subtotal amount before tax or fees' },
  tax: { type: 'money', description: 'sales tax or VAT amount charged' },
  total: { type: 'money', description: 'final total amount due or paid', required: true },
  dueDate: { type: 'date', description: 'payment due date', aliases: ['due', 'pay by'] },
  paymentTerms: { type: 'string', description: 'payment terms such as Net 30, Net 15, or Due on receipt', aliases: ['terms'] },
  paid: { type: 'boolean', description: 'whether the invoice or receipt has already been paid or settled', aliases: ['is paid', 'settled'] },
  lineItems: {
    type: 'array',
    description: 'itemized billing line items',
    items: {
      type: 'object',
      properties: {
        description: { type: 'string', description: 'line item product or service description' },
        qty: { type: 'number', description: 'quantity of units' },
        unitPrice: { type: 'money', description: 'price per single unit' },
        lineTotal: { type: 'money', description: 'extended total price for this line item' }
      }
    }
  },
  notes: { type: 'string', description: 'additional open-ended billing or memo notes', nullable: true }
}

const SUPPORT_SCHEMA = {
  customerName: { type: 'string', description: 'name of the customer or user reporting the issue', aliases: ['customer', 'reporter', 'user'], required: true },
  accountTier: { type: 'enum', values: ['free', 'starter', 'pro', 'enterprise'], description: 'subscription plan or account tier of the customer', aliases: ['tier', 'plan'] },
  severity: { type: 'enum', values: ['low', 'medium', 'high', 'critical'], description: 'incident or ticket severity level', aliases: ['priority', 'sev'], required: true },
  productArea: { type: 'string', description: 'affected product module, component, or feature area', aliases: ['area', 'component', 'module'], required: true },
  incidentId: { type: 'string', description: 'incident or ticket tracking identifier', aliases: ['ticket id', 'case id', 'incident #'] },
  affectedSystems: {
    type: 'array',
    description: 'list of impacted services, cloud regions, and error codes',
    items: {
      type: 'object',
      properties: {
        service: { type: 'string', description: 'service or microservice name' },
        region: { type: 'string', description: 'cloud region or datacenter' },
        errorCode: { type: 'string', description: 'HTTP status or application error code' }
      }
    }
  },
  workaroundAvailable: { type: 'boolean', description: 'whether a temporary workaround exists for the customer', aliases: ['has workaround'] },
  escalationNeeded: { type: 'boolean', description: 'whether the ticket needs escalation to engineering or on-call', aliases: ['escalate', 'needs escalation'] },
  summary: { type: 'string', description: 'concise open-vocabulary summary of the reported incident or request', nullable: true }
}

const COMMERCE_COMMANDS = [
  { id: 'starter_design_monthly', label: 'Starter Design Monthly', description: 'Best for solo designers and freelancers needing Figma sync, moodboards, and lightweight prototype handoff' },
  { id: 'starter_dev_monthly', label: 'Starter Dev Monthly', description: 'Best for indie developers building personal automations with webhooks, CLI tooling, and REST API access' },
  { id: 'starter_annual_bundle', label: 'Starter Annual Bundle', description: 'Budget annual starter workspace for solo creators and students building portfolios and static mockups' },
  { id: 'team_creative_monthly', label: 'Team Creative Monthly', description: 'Best for early-stage design startups needing Figma/Sketch live sync, shared component libraries, and team comments' },
  { id: 'team_engineering_monthly', label: 'Team Engineering Monthly', description: 'Best for agile software teams needing CI/CD pipeline integrations, automated testing hooks, and Git sync' },
  { id: 'team_creative_annual', label: 'Team Creative Annual', description: 'Annual workspace for growing creative agencies needing brand kits, design tokens, and client review links' },
  { id: 'business_growth_monthly', label: 'Business Growth Monthly', description: 'Built for scaling B2B organizations requiring SAML SSO, role-based access control, and analytics dashboards' },
  { id: 'business_ops_annual', label: 'Business Ops Annual', description: 'Cost-effective annual business plan for cross-functional operations teams needing audit logs and workflow automation' },
  { id: 'business_healthcare_annual', label: 'Business Healthcare Annual', description: 'Designed for digital health startups and medical clinics needing signed HIPAA BAA, PHI encryption, and clinical compliance' },
  { id: 'enterprise_scale_annual', label: 'Enterprise Scale Annual', description: 'Global enterprise platform with dedicated customer success manager, custom SLA guarantees, and multi-region failover' },
  { id: 'enterprise_regulated_annual', label: 'Enterprise Regulated Annual', description: 'Maximum compliance enterprise suite for hospitals, fintech banks, and regulated teams needing HIPAA, SOC2, and 24/7 concierge' },
  { id: 'enterprise_legacy_monthly', label: 'Enterprise Legacy Monthly', description: 'Deprecated legacy monthly enterprise contract retained only for grandfathered on-premise accounts', disabled: true }
]

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

function readBytes(rel) {
  return new Uint8Array(fs.readFileSync(path.join(ROOT, rel)))
}

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function listFilesRec(dir, pred) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) out.push(...listFilesRec(full, pred))
    else if (pred(full, ent.name)) out.push(full)
  }
  return out.sort()
}

function withTempDirAsync(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'funcs-v01-test-'))
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true })
    })
}

function assertFuncEnvelope(res, label) {
  assert.ok(res && typeof res === 'object' && !Array.isArray(res), `${label}: expected object`)
  assert.ok(
    ['resolved', 'ready', 'partial', 'unknown', 'unavailable', 'escalate'].includes(res.status),
    `${label}: unexpected status "${res.status}"`
  )
  assert.ok(Array.isArray(res.issues), `${label}: issues must be array`)
  assert.ok(Array.isArray(res.candidates), `${label}: candidates must be array`)
  assert.ok('blocked' in res, `${label}: missing blocked`)
  assert.ok('question' in res, `${label}: missing question`)
  if ('route' in res && res.route !== undefined) {
    assert.ok(['act', 'clarify', 'escalate'].includes(res.route), `${label}: unexpected route "${res.route}"`)
  }
}

function collectSpanEntries(obj, out = []) {
  if (!obj || typeof obj !== 'object') return out
  if (typeof obj.start === 'number' && typeof obj.end === 'number' && typeof obj.text === 'string') {
    out.push(obj)
    return out
  }
  if (Array.isArray(obj)) {
    for (const item of obj) collectSpanEntries(item, out)
    return out
  }
  for (const val of Object.values(obj)) collectSpanEntries(val, out)
  return out
}

function l2Norm(vec) {
  let ss = 0
  for (let i = 0; i < vec.length; i++) ss += vec[i] * vec[i]
  return Math.sqrt(ss)
}

function createRng(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function findLocalModelDir() {
  const candidates = [
    process.env.FUNCS_CACHE_DIR,
    path.join(ROOT, 'site', 'funcs'),
    path.join(ROOT, '.local-models'),
    path.join(ROOT, 'release-assets'),
    path.join(os.homedir(), '.cache', 'funcs', 'v0.1')
  ].filter(Boolean)

  const required = ['light.base.func', 'ettin.vocab.json', 'intent.base.func', 'minilm6.vocab.txt']
  for (const dir of candidates) {
    if (required.every(f => fs.existsSync(path.join(dir, f)))) return dir
  }
  return null
}

const LOCAL_MODEL_DIR = findLocalModelDir()
const ALLOW_CI_MODEL_SKIP = process.env.CI === 'true' && !LOCAL_MODEL_DIR

function requireLocalModelDir() {
  if (!LOCAL_MODEL_DIR) {
    assert.fail(
      'Base model weights (light.base.func, ettin.vocab.json, intent.base.func, minilm6.vocab.txt) not found in site/funcs/, .local-models/, or FUNCS_CACHE_DIR.'
    )
  }
  return LOCAL_MODEL_DIR
}

function stageLocalModelDir(destDir) {
  const srcDir = requireLocalModelDir()
  for (const file of ['light.base.func', 'ettin.vocab.json', 'intent.base.func', 'minilm6.vocab.txt']) {
    fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file))
  }
  fs.copyFileSync(path.join(ROOT, 'models.manifest.json'), path.join(destDir, 'models.manifest.json'))
  return destDir
}

function startStaticServer(fileMap, { failAllWith = null } = {}) {
  const requests = []
  const server = http.createServer((req, res) => {
    const cleanPath = (req.url || '/').split('?')[0].replace(/^\/+/, '')
    const fileName = path.posix.basename(cleanPath)
    requests.push(cleanPath)

    if (failAllWith !== null) {
      res.writeHead(failAllWith)
      res.end('Injected error')
      return
    }

    const entry = fileMap.get(cleanPath) ?? fileMap.get(fileName)
    if (!entry) {
      res.writeHead(404)
      res.end('Not found')
      return
    }
    const buf = typeof entry === 'function' ? entry(cleanPath) : entry
    res.writeHead(200, {
      'Content-Type': cleanPath.endsWith('.json') ? 'application/json' : 'application/octet-stream',
      'Content-Length': String(buf.byteLength)
    })
    res.end(buf)
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({
        url: `http://127.0.0.1:${addr.port}/`,
        requests,
        close: () => new Promise(r => server.close(r))
      })
    })
  })
}

function buildSyntheticEmbedOnlyFnc2(crc32Fn, {
  vocabSize = 8,
  hiddenDim = 64,
  intermediateDim = 64,
  numHeads = 4,
  maxSeqLen = 16
} = {}) {
  const FLAG_BERT = 0x08
  const FLAG_EMBED_ONLY = 0x20
  const DTYPE_F32 = 3

  const tensorSpecs = [
    [1, 0, vocabSize, hiddenDim],
    [4, 0, maxSeqLen, hiddenDim],
    [5, 0, 1, hiddenDim],
    [2, 0, 1, hiddenDim],
    [6, 0, 1, hiddenDim],
    [10, 0, 1, hiddenDim],
    [16, 0, 1, hiddenDim],
    [11, 0, 3 * hiddenDim, hiddenDim],
    [12, 0, hiddenDim, hiddenDim],
    [13, 0, 1, hiddenDim],
    [19, 0, 1, hiddenDim],
    [14, 0, intermediateDim, hiddenDim],
    [15, 0, hiddenDim, intermediateDim]
  ]

  const align16 = n => (n + 15) & ~15
  const dirOffset = 128
  let curOffset = align16(dirOffset + tensorSpecs.length * 32)
  const rng = createRng(909)

  const records = tensorSpecs.map(([tag, layerIdx, rows, cols]) => {
    const dataLen = rows * cols * 4
    const dataOffset = curOffset
    curOffset = align16(curOffset + dataLen)
    const vals = new Float32Array(rows * cols)
    if (tag === 2 || tag === 10 || tag === 13) {
      vals.fill(1.0)
    } else if (tag !== 6 && tag !== 16 && tag !== 19) {
      for (let i = 0; i < vals.length; i++) vals[i] = (rng() * 2 - 1) * 0.25
    }
    return { tag, layerIdx, rows, cols, dataOffset, dataLen, vals }
  })

  const buf = new Uint8Array(curOffset)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x46; buf[1] = 0x4e; buf[2] = 0x43; buf[3] = 0x32
  dv.setUint32(4, 2, true)
  dv.setUint32(8, FLAG_BERT | FLAG_EMBED_ONLY, true)
  dv.setUint32(12, vocabSize, true)
  dv.setUint32(16, hiddenDim, true)
  dv.setUint32(20, intermediateDim, true)
  dv.setUint32(24, 1, true)
  dv.setUint32(28, 1, true)
  dv.setUint32(32, numHeads, true)
  dv.setUint32(36, 0, true)
  dv.setUint32(40, maxSeqLen, true)
  dv.setUint32(44, 0, true)
  dv.setUint32(48, records.length, true)
  dv.setUint32(52, 0, true)
  dv.setUint32(56, 0, true)
  dv.setFloat32(64, 10000.0, true)
  dv.setFloat32(68, 1e-12, true)
  dv.setFloat32(72, 1.0, true)
  dv.setFloat32(76, 1.0, true)
  dv.setFloat32(80, 1.0, true)
  dv.setFloat32(84, 0.0, true)
  dv.setUint32(88, 1, true)
  dv.setUint32(92, 2, true)
  dv.setUint32(96, 3, true)

  for (let i = 0; i < records.length; i++) {
    const rec = records[i]
    const off = dirOffset + i * 32
    dv.setUint16(off, rec.tag, true)
    dv.setUint16(off + 2, rec.layerIdx, true)
    dv.setUint16(off + 4, DTYPE_F32, true)
    dv.setUint32(off + 8, rec.rows, true)
    dv.setUint32(off + 12, rec.cols, true)
    dv.setUint32(off + 16, rec.dataOffset, true)
    dv.setUint32(off + 20, rec.dataLen, true)
    dv.setUint32(off + 24, 0, true)
    dv.setUint32(off + 28, 0, true)
    new Float32Array(buf.buffer, rec.dataOffset, rec.vals.length).set(rec.vals)
  }

  dv.setUint32(60, crc32Fn(buf.subarray(64)), true)
  return buf
}

// ---------------------------------------------------------------------------
// 1. Cleanliness, Build, Tarball (< 150 KB) & Zero-Jargon Guardrails
// ---------------------------------------------------------------------------

test('1a. Clean human-readable source, zero dropped modules, and zero node:/ORT/jargon leaks', () => {
  for (const dropped of [
    'src/compile.mjs',
    'src/preview-async.mjs',
    'src/runtime.mjs',
    'src/mac-choices.mjs',
    'src/plato.mjs'
  ]) {
    assert.equal(fs.existsSync(path.join(ROOT, dropped)), false, `Dropped module must not exist: ${dropped}`)
  }

  const sourceFiles = [
    ...listFilesRec(path.join(ROOT, 'src'), f => f.endsWith('.mjs')),
    ...listFilesRec(path.join(ROOT, 'types'), f => f.endsWith('.d.ts')),
    path.join(ROOT, 'bin/funcs.mjs')
  ]
  assert.ok(sourceFiles.length >= 14, 'Expected src/*.mjs, types/*.d.ts, and bin/funcs.mjs')

  for (const absPath of sourceFiles) {
    const rel = path.relative(ROOT, absPath)
    const text = fs.readFileSync(absPath, 'utf8')
    const lines = text.split('\n')
    const nonEmptyLens = lines.map(l => l.length).filter(n => n > 0).sort((a, b) => a - b)
    const medianLen = nonEmptyLens.length ? nonEmptyLens[Math.floor(nonEmptyLens.length / 2)] : 0

    if (text.length > 80) assert.ok(lines.length >= 4, `${rel} must be multi-line formatted`)
    if (text.length > 400) assert.ok(lines.length >= 10, `${rel} looks compacted (${lines.length} lines)`)
    assert.ok(medianLen < 100, `${rel} median line length ${medianLen} >= 100 (looks minified)`)

    const packedLines = lines.filter(
      l =>
        l.length > 500 &&
        ((l.match(/;/g) || []).length >= 2 ||
          (l.match(/\b(?:export|import|function|const|let|var|return|if|for|interface|type)\b/g) || []).length >= 3)
    )
    assert.equal(packedLines.length, 0, `${rel} contains minified packed lines`)
    assert.ok(
      !/\b(?:function\s+\w*\s*\(|(?:const|let)\s+\w+\s*=\s*\()[a-z],[a-z],[a-z],[a-z],[a-z]\)/.test(text),
      `${rel} appears minified`
    )
  }

  for (const dir of ['src', 'dist']) {
    for (const absPath of listFilesRec(path.join(ROOT, dir), f => f.endsWith('.mjs'))) {
      const rel = path.relative(ROOT, absPath)
      const code = fs.readFileSync(absPath, 'utf8')
      assert.ok(!/(?:^|\n)\s*(?:import|export)\b[^;\n]*['"]node:/m.test(code), `${rel} has top-level node:* import`)
      assert.ok(!/\bimport\s*\(\s*['"]node:/.test(code), `${rel} has dynamic node:* import`)
      assert.ok(!/onnxruntime-web/i.test(code), `${rel} references onnxruntime-web`)
    }
  }

  // Strict research-jargon scan across types/, bin/, README.md, site/
  const strictForbidden = [
    /Milestone\s*\d+/i,
    /BLIND_113/i,
    /BLIND_TRIO_B/i,
    /PREVIEW_BLIND/i,
    /Neg\s*DFP/i,
    /\bR2A\b/,
    /Eq\.?\s*8\.2\.2/i,
    /Equation\s*8\.2\.2/i,
    /\bPLTC\b/,
    /\bFNC2\b/,
    /\bFMEM\b/,
    /\bTrio\b/,
    /funcs\.ai/i
  ]

  const strictTargets = [
    ...listFilesRec(path.join(ROOT, 'types'), f => f.endsWith('.d.ts')),
    path.join(ROOT, 'bin/funcs.mjs'),
    path.join(ROOT, 'README.md'),
    ...listFilesRec(path.join(ROOT, 'site'), f => /\.(html|mjs|js|css)$/.test(f))
  ]

  for (const absPath of strictTargets) {
    const rel = path.relative(ROOT, absPath)
    let content = fs.readFileSync(absPath, 'utf8')
    // Binary-compatibility exempt WASM filenames in bin/ or site/ or docs
    content = content.replace(/fnc2_kernel\.wasm/g, '').replace(/plato112_learn\.wasm/g, '')
    for (const pat of strictForbidden) {
      assert.ok(!pat.test(content), `Forbidden jargon (${pat}) found in ${rel}`)
    }
    assert.ok(!/\bPlato\b/i.test(content), `Forbidden jargon "Plato" found in ${rel}`)
  }

  // Scan src/*.mjs honoring binary-compatibility exemptions in SPEC.md
  const srcForbidden = [
    /Milestone\s*\d+/i,
    /BLIND_113/i,
    /BLIND_TRIO_B/i,
    /PREVIEW_BLIND/i,
    /Neg\s*DFP/i,
    /\bR2A\b/,
    /Eq\.?\s*8\.2\.2/i,
    /Equation\s*8\.2\.2/i,
    /funcs\.ai/i,
    /\bTrio\b/,
    /\bPlato\b/i
  ]
  for (const absPath of listFilesRec(path.join(ROOT, 'src'), f => f.endsWith('.mjs'))) {
    const rel = path.relative(ROOT, absPath)
    let content = fs.readFileSync(absPath, 'utf8')
    content = content.replace(/plato112_learn\.wasm/g, '').replace(/fnc2_kernel\.wasm/g, '')
    for (const pat of srcForbidden) {
      assert.ok(!pat.test(content), `Forbidden jargon (${pat}) found in ${rel}`)
    }
  }
  for (const absPath of [
    ...listFilesRec(path.join(ROOT, 'src'), f => f.endsWith('.mjs')),
    ...listFilesRec(path.join(ROOT, 'bin'), f => f.endsWith('.mjs')),
    ...listFilesRec(path.join(ROOT, 'site'), f => /\.(html|mjs|js|css)$/.test(f)),
    path.join(ROOT, 'models.manifest.json'),
    path.join(ROOT, 'README.md'),
    path.join(ROOT, 'RELEASE_CHECKLIST.md')
  ]) {
    const rel = path.relative(ROOT, absPath)
    const content = fs.readFileSync(absPath, 'utf8')
    assert.ok(!/models\.funcs\.com/i.test(content), `Removed CDN models.funcs.com reference found in ${rel}`)
    assert.ok(!/cloudflare\s*r2/i.test(content), `Removed Cloudflare R2 reference found in ${rel}`)
  }
})

test('1b. npm run build -> dist/, vercel.json validity, & npm pack --dry-run --json (< 150 KB, clean allowlist)', () => {
  const pkg = JSON.parse(readText('package.json'))
  assert.equal(pkg.name, '@rosswaycaster/funcs')
  assert.equal(pkg.version, JSON.parse(readText('models.manifest.json')).version)
  assert.equal(pkg.private, false)
  assert.deepEqual(pkg.dependencies ?? {}, {}, 'dependencies must be {}')
  assert.equal(pkg.bin?.funcs, './bin/funcs.mjs')

  const buildRes = spawnSync('npm', ['run', 'build'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(buildRes.status, 0, `npm run build failed:\n${buildRes.stderr}\n${buildRes.stdout}`)

  for (const rel of [
    'dist/index.mjs',
    'dist/core.mjs',
    'dist/extract.mjs',
    'dist/extract-neural.mjs',
    'dist/extract-recovery.mjs',
    'dist/extract-invoice.mjs',
    'dist/semantic.mjs',
    'dist/cartridge.mjs',
    'dist/fmem.mjs',
    'dist/models.mjs',
    'dist/utils.mjs',
    'dist/pltc-v2.mjs',
    'dist/fnc2.mjs',
    'dist/guard.mjs',
    'dist/webgpu.mjs'
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing built file: ${rel}`)
  }

  const packRes = spawnSync('npm', ['pack', '--dry-run', '--json', '--silent'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(packRes.status, 0, `npm pack --dry-run --json failed:\n${packRes.stderr}`)
  const packArr = JSON.parse(packRes.stdout)
  assert.ok(Array.isArray(packArr) && packArr.length === 1)
  const info = packArr[0]

  console.log(`npm pack --dry-run size: ${info.size} B (unpacked: ${info.unpackedSize} B, limit < 150,000 B)`)
  assert.ok(info.size < 150_000, `Tarball size ${info.size} B must be < 150,000 B`)

  const packedPaths = new Set((info.files || []).map(f => f.path))
  for (const reqPath of [
    'bin/funcs.mjs',
    'bin/dist/main.mjs',
    'bin/dist/train.mjs',
    'bin/train/cli.mjs',
    'dist/train-adapter.mjs',
    'dist/train.mjs',
    'dist/train-task.mjs',
    'bin/train/starter.json',
    'assets/fnc2_kernel.wasm',
    'assets/plato112_learn.wasm',
    'models.manifest.json',
    'README.md',
    'LICENSE',
    'NOTICES.txt',
    'dist/index.mjs',
    'dist/core.mjs',
    'types/index.d.ts',
    'types/core.d.ts',
    'types/schemas.d.ts',
    'dist/schemas.mjs',
    'package.json'
  ]) {
    assert.ok(packedPaths.has(reqPath), `Tarball missing allowlisted entry: ${reqPath}`)
  }

  const forbidden = [
    /^src\//,
    /^wasm\//,
    /^site\//,
    /^examples\//,
    /^cartridges\//,
    /^scripts\//,
    /^(?:research|mobile|\.site-build|\.local-models)\//,
    /^release-assets\//,
    /^vercel\.json$/,
    /\.base\.func$/,
    /\.fnc2$/,
    /\.pltc$/,
    /\.vocab\./,
    /(^|\/)vocab\.txt$/
  ]
  for (const p of packedPaths) {
    for (const pat of forbidden) {
      assert.ok(!pat.test(p), `Tarball must NOT include forbidden path: ${p}`)
    }
  }

  // All public routes must resolve inside the isolated static site build.
  const vercelPath = path.join(ROOT, 'vercel.json')
  assert.ok(fs.existsSync(vercelPath), 'Missing vercel.json')
  const vercel = JSON.parse(fs.readFileSync(vercelPath, 'utf8'))
  assert.equal(vercel.outputDirectory, '.site-build')
  assert.match(vercel.buildCommand, /node scripts\/stage-site\.mjs/)
  const rewrites = vercel.rewrites || []
  for (const [srcRoute, destHtml] of [
    ['/', '/site/index.html'],
    ['/playground', '/site/playground.html'],
    ['/trainer', '/site/trainer.html'],
    ['/docs', '/site/docs.html']
  ]) {
    assert.ok(
      rewrites.some(r => r.source === srcRoute && r.destination === destHtml),
      `vercel.json missing rewrite ${srcRoute} -> ${destHtml}`
    )
  }
  const headers = vercel.headers || []
  const hasImmutableFor = ext =>
    headers.some(
      h =>
        String(h.source || '').includes(ext) &&
        Array.isArray(h.headers) &&
        h.headers.some(
          kv =>
            String(kv.key || '').toLowerCase() === 'cache-control' &&
            /immutable/i.test(String(kv.value || ''))
        )
    )
  assert.ok(hasImmutableFor('.wasm'), 'vercel.json must set immutable Cache-Control on .wasm')
  assert.ok(hasImmutableFor('.func'), 'vercel.json must set immutable Cache-Control on .func')
  const hasNosniffFor = ext =>
    headers.some(
      h =>
        String(h.source || '').includes(ext) &&
        Array.isArray(h.headers) &&
        h.headers.some(
          kv => String(kv.key || '').toLowerCase() === 'x-content-type-options' && String(kv.value || '').toLowerCase() === 'nosniff'
        )
    )
  assert.ok(hasNosniffFor('.wasm'), 'vercel.json must set X-Content-Type-Options: nosniff on .wasm')
  assert.ok(hasNosniffFor('.func'), 'vercel.json must set X-Content-Type-Options: nosniff on .func')
})

test('1c. Static build contains the public runtime and verified demos without local assets', () =>
  withTempDirAsync(async dir => {
    stageSite(dir)
    const paths = listFilesRec(dir, () => true).map(file => path.relative(dir, file).split(path.sep).join('/'))
    const publicFiles = new Set(paths)
    const manifest = JSON.parse(readText('models.manifest.json'))
    assert.deepEqual(paths.filter(name => name.startsWith('cartridges/')),
      Object.values(manifest.cartridges).map(x => 'cartridges/' + x.file).sort())
    assert.deepEqual(paths.filter(name => name.startsWith('assets/')),
      ['assets/fnc2_kernel.wasm', 'assets/plato112_learn.wasm'])
    for (const name of paths) {
      assert.match(name, /^(site\/|dist\/|assets\/|cartridges\/|models\.manifest\.json$|robots\.txt$|sitemap\.xml$)/)
      assert.doesNotMatch(name, /^site\/funcs\/|\.base\.func$|\.vocab\.|\.zip$/)
      if (!/^site\/.*\.(?:html|css|mjs)$/.test(name)) continue
      const text = fs.readFileSync(path.join(dir, name), 'utf8')
      for (const [, file] of text.matchAll(/["']\/((?:site|dist|cartridges)\/[\w./-]+)["']/g)) {
        assert.ok(publicFiles.has(file), name + ' references missing file ' + file)
      }
    }
    for (const { destination } of JSON.parse(readText('vercel.json')).rewrites) {
      const slugs = destination.includes(':fn')
        ? [...pages.keys()].filter(route => route.startsWith('/docs/')).map(route => route.slice(6)) : ['']
      assert.ok(slugs.length)
      for (const slug of slugs) {
        const file = destination.slice(1).replace(':fn', slug)
        assert.ok(publicFiles.has(file), 'Missing route destination ' + file)
      }
    }
    assert.ok(publicFiles.has('site/pages/trainer-worker.mjs'))
    for (const mod of ['index', 'core', 'train', 'cartridge', 'fnc2']) {
      await import(pathToFileURL(path.join(dir, 'dist', mod + '.mjs')))
    }
    const privateFile = path.join(dir, 'private.txt')
    fs.writeFileSync(privateFile, 'keep')
    assert.throws(() => stageSite(dir), /Unexpected file/)
    assert.equal(fs.readFileSync(privateFile, 'utf8'), 'keep')
  }))

// ---------------------------------------------------------------------------
// 2. Sync extract() + funcs/core Deterministic Tests
// ---------------------------------------------------------------------------

test('2a. Lazy import speed (< 200 ms), 0 WASM loads, and sync extract() < 1 ms + TypeError & pollution guards', () => {
  const probe = `
    import assert from 'node:assert/strict';
    import { performance } from 'node:perf_hooks';

    const t0 = performance.now();
    const api = await import('@rosswaycaster/funcs');
    const core = await import('@rosswaycaster/funcs/core');
    const importMs = performance.now() - t0;

    assert.deepEqual(Object.keys(api).sort(), ['configure', 'extract', 'intent', 'preload']);
    assert.deepEqual(
      Object.keys(core).sort(),
      ['compose', 'direction', 'normalizeQuantity', 'pipe', 'quantities', 'resolve', 'split', 'splitClauses', 'targets']
    );

    const schema = {
      email: { type: 'email', required: true },
      budget: { type: 'money', unit: 'USD', required: true },
      timeout: { type: 'duration', unit: 's' },
      dueDate: { type: 'date' },
      priority: { type: 'enum', values: ['low', 'medium', 'high'] }
    };
    const text = '🚀 Contact alice@example.com, budget is $250, timeout 2h30m, due 2026-07-12, priority: high.';
    api.extract(text, schema); // warmup

    const t1 = performance.now();
    let res;
    for (let i = 0; i < 40; i++) res = api.extract(text, schema);
    const perCallMs = (performance.now() - t1) / 40;

    assert.equal(res.status, 'resolved');
    assert.equal(text.slice(res.spans.email.start, res.spans.email.end), 'alice@example.com');
    assert.equal(text.slice(res.spans.budget.start, res.spans.budget.end), '$250');

    for (const badOpts of [
      { tier: 'light' },
      { cartridge: new Uint8Array(16) },
      { memory: new Uint8Array(16) },
      { onProgress: () => {} },
      { signal: new AbortController().signal },
      { backend: 'webgpu' }
    ]) {
      assert.throws(() => api.extract(text, schema, badOpts), TypeError);
    }

    assert.equal(Boolean(globalThis[Symbol.for('funcs.fnc2.loaded')]), false);
    console.log(JSON.stringify({ importMs, perCallMs }));
  `

  const res = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(res.status, 0, `Sync probe failed:\n${res.stderr}\n${res.stdout}`)
  const { importMs, perCallMs } = JSON.parse(res.stdout.trim())
  assert.ok(importMs < 200, `Import took ${importMs.toFixed(2)} ms (>= 200 ms)`)
  assert.ok(perCallMs < 1.0, `Sync extract() warm latency ${perCallMs.toFixed(3)} ms (>= 1 ms)`)
})

test('2b. Sync extract() UTF-16 spans, uncertainty/negation guards, prototype-pollution guards, & funcs/core helpers', async () => {
  const { extract } = await import('@rosswaycaster/funcs')
  const core = await import('@rosswaycaster/funcs/core')

  // Prototype-pollution & input validation guards
  for (const badKey of ['__proto__', 'constructor', 'prototype']) {
    const badSchema = JSON.parse(`{"${badKey}":{"type":"enum","values":["alpha","beta"]}}`)
    assert.throws(() => extract('alpha', badSchema), TypeError)
    await assert.rejects(() => extract.async('alpha', badSchema), TypeError)
    const nestedBad = { wrap: { type: 'object', properties: JSON.parse(`{"${badKey}":{"type":"string"}}`) } }
    await assert.rejects(() => extract.async('alpha', nestedBad), TypeError)
  }
  assert.equal(({}).polluted, undefined)
  assert.throws(() => extract(123, { a: { type: 'string' } }), TypeError)
  assert.equal(extract('a'.repeat(50_000), { a: { type: 'string' } }).status, 'unknown')
  assert.throws(() => extract('a'.repeat(50_001), { a: { type: 'string' } }), RangeError)
  assert.throws(() => extract('hello', {}), TypeError)

  // Quoted whitespace & UTF-16 span invariant (must trim value & point span to trimmed slice, never leak raw quotes)
  const qwText = '🚀 customer: " Alice ", note: \'  Urgent  \''
  const qwRes = extract(qwText, { customer: { type: 'string', required: true }, note: { type: 'string' } })
  assert.equal(qwRes.status, 'resolved')
  assert.equal(qwRes.fields.customer, 'Alice')
  assert.equal(qwRes.fields.note, 'Urgent')
  assert.equal(qwText.slice(qwRes.spans.customer.start, qwRes.spans.customer.end), 'Alice')
  assert.equal(qwText.slice(qwRes.spans.note.start, qwRes.spans.note.end), 'Urgent')
  for (const emptyQuoted of ['customer: "   "', 'customer: ""', "customer: '   '"]) {
    const emptyRes = extract(emptyQuoted, { customer: { type: 'string', required: true } })
    assert.equal(emptyRes.status, 'unknown', `${emptyQuoted} must not resolve literal quotes`)
    assert.equal(emptyRes.fields.customer, undefined)
  }

  // Negation, uncertainty, and ambiguous dates
  const neg = extract('Not $50 and not high priority, budget around $100 to $200', {
    budget: { type: 'money', required: true },
    priority: { type: 'enum', values: ['low', 'high'] }
  })
  assertFuncEnvelope(neg, 'extract-negated')
  assert.equal(neg.status, 'unknown')
  assert.deepEqual(neg.fields, {})

  const ambigDate = extract('Launch on 03/04/2026', { launch: { type: 'date', required: true } })
  assert.equal(ambigDate.status, 'unknown')
  assert.ok(ambigDate.issues.some(i => i.code === 'AMBIGUOUS_DATE'))

  // Multi-same-type + UTF-16 emoji safety
  const emojiText = '📦 Min $10 and max $50, contact bob@acme.io'
  const multi = extract(emojiText, {
    minPrice: { type: 'money' },
    maxPrice: { type: 'money' },
    email: { type: 'email', required: true }
  })
  assert.equal(multi.status, 'resolved')
  assert.deepEqual(multi.fields, { minPrice: 10, maxPrice: 50, email: 'bob@acme.io' })
  for (const sp of collectSpanEntries(multi.spans)) {
    assert.equal(emojiText.slice(sp.start, sp.end), sp.text)
  }

  // funcs/core deterministic helpers
  const cards = [
    { id: 'c1', name: 'Offers', type: 'card' },
    { id: 'c2', name: 'News', type: 'card' },
    { id: 'h1', name: 'Headline', type: 'headline' }
  ]
  const r = core.resolve('the card before News', cards)
  assert.equal(r.status, 'resolved')
  assert.equal(r.id, 'c1')

  const t = core.targets('all items except "Headline"', cards)
  assert.equal(t.status, 'resolved')
  assert.deepEqual(t.ids, ['c1', 'c2'])
  assert.deepEqual(t.excluded, ['h1'])

  const q = core.quantities('Budget $250 for 2h30m at 15% off')
  assert.equal(q.status, 'resolved')
  assert.deepEqual(q.items.map(i => [i.kind, i.value]), [['money', 250], ['duration', 9000], ['percent', 15]])

  const nq = core.normalizeQuantity('one hour and thirty minutes', 'duration')
  assert.equal(nq.status, 'resolved')
  assert.equal(nq.value, 5400)
  assert.equal(nq.unit, 's')

  assert.deepEqual(core.split('Resize "Save & Exit" to 1.5x, then hide it'), ['Resize "Save & Exit" to 1.5x', 'hide it'])
  const sc = core.splitClauses('Hide Offers, then move News left')
  assert.equal(sc.status, 'resolved')
  assert.equal(sc.clauses.length, 2)

  const dir = core.direction('move 20px left slightly')
  assert.equal(dir.status, 'resolved')
  assert.equal(dir.direction, 'left')
  assert.deepEqual(dir.amount, { value: 20, unit: 'px' })

  let called = false
  const p = core.pipe(
    x => core.resolve(x.ref, x.items),
    res => {
      called = true
      return res
    }
  )
  assert.equal(p({ ref: 'the card', items: cards }).status, 'unknown')
  assert.equal(called, false)

  const c = core.compose(
    res => ({ ...res, audited: true }),
    text => core.quantities(text)
  )
  const cOut = c('Pay $100, not $200')
  assert.equal(cOut.status, 'partial')
  assert.equal(cOut.audited, true)
})

// ---------------------------------------------------------------------------
// 3. WASM Kernel Checks & .mem.func (FMEM v1) Codec
// ---------------------------------------------------------------------------

test('3a. Both WASM binaries have 0 host imports & synthetic FLAG_EMBED_ONLY executes cleanly', async () => {
  for (const wasmRel of ['assets/fnc2_kernel.wasm', 'assets/plato112_learn.wasm']) {
    const mod = await WebAssembly.compile(readBytes(wasmRel))
    assert.equal(WebAssembly.Module.imports(mod).length, 0, `${wasmRel} must have 0 host imports`)
  }

  const { crc32 } = await import('../dist/utils.mjs')
  const synthBytes = buildSyntheticEmbedOnlyFnc2(crc32, { hiddenDim: 64, intermediateDim: 64, maxSeqLen: 16 })
  const mod = await WebAssembly.compile(readBytes('assets/fnc2_kernel.wasm'))
  const inst = await WebAssembly.instantiate(mod, {})
  const ex = inst.exports

  const mPtr = ex.fnc2_alloc(synthBytes.byteLength)
  assert.ok(mPtr > 0)
  new Uint8Array(ex.memory.buffer, mPtr, synthBytes.byteLength).set(synthBytes)
  assert.equal(ex.fnc2_init(mPtr, synthBytes.byteLength), 0)
  assert.equal(ex.fnc2_hidden_dim(), 64)

  const idsPtr = ex.fnc2_alloc(16 * 4)
  const outPtr = ex.fnc2_alloc(64 * 4)
  new Uint32Array(ex.memory.buffer, idsPtr, 4).set([1, 4, 5, 2])
  for (const mode of [0, 1]) {
    assert.equal(ex.fnc2_embed(idsPtr, 4, mode, outPtr), 0)
    const vec = new Float32Array(ex.memory.buffer, outPtr, 64)
    assert.ok(Math.abs(l2Norm(vec) - 1.0) <= 1e-5)
  }
})

test('3b. .mem.func (FMEM v1) f32/int8 round-trip, constant size, ||A_t||_op <= 1.0, & tamper rejection', async () => {
  const fmem = await import('../dist/fmem.mjs')
  const utils = await import('../dist/utils.mjs')

  const dim = 64
  const labels = ['delete_selection', 'duplicate_selection', 'group_layers', 'undo']
  const compatHash = new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88])

  const orthoMat = utils.buildOrthonormalMatrix(dim, dim, 42)
  const orthoNorm = utils.computeSpectralNorm(orthoMat, dim)
  const unitOpMat = new Float32Array(orthoMat.length)
  for (let i = 0; i < orthoMat.length; i++) unitOpMat[i] = orthoMat[i] / orthoNorm
  assert.ok(Math.abs(utils.computeSpectralNorm(unitOpMat, dim) - 1.0) <= 1e-5)

  const f32Bytes = fmem.encodeFmem({
    dim,
    dtype: 'f32',
    inputDim: 384,
    stepCount: 7,
    eq822: true,
    kind: 'intent',
    compatHash,
    labels,
    projectorSeed: 112,
    matrix: unitOpMat
  })
  assert.ok(f32Bytes.byteLength >= 16_448 && f32Bytes.byteLength <= 17_500)
  const f32Info = fmem.inspectFmem(f32Bytes)
  assert.equal(f32Info.kind, 'learn-memory')
  assert.equal(f32Info.version, 1)
  assert.equal(f32Info.crcValid, true)

  const f32Parsed = fmem.parseFmem(f32Bytes, { expectedDim: 64, expectedKind: 'intent', expectedCompatHash: compatHash })
  assert.deepEqual(f32Parsed.labelIndex.labels, labels)
  let maxDiff = 0
  for (let i = 0; i < unitOpMat.length; i++) maxDiff = Math.max(maxDiff, Math.abs(f32Parsed.matrix[i] - unitOpMat[i]))
  assert.ok(maxDiff <= 1e-6)

  const int8Bytes = fmem.encodeFmem({
    dim,
    dtype: 'int8',
    inputDim: 384,
    stepCount: 7,
    eq822: true,
    kind: 'intent',
    compatHash,
    labels,
    projectorSeed: 112,
    matrix: unitOpMat
  })
  assert.ok(int8Bytes.byteLength >= 4_160 && int8Bytes.byteLength <= 5_200)
  const int8Parsed = fmem.parseFmem(int8Bytes, { expectedDim: 64, expectedKind: 'intent', expectedCompatHash: compatHash })
  assert.ok(utils.computeSpectralNorm(int8Parsed.matrix, dim) <= 1.0)
  assert.ok(int8Parsed.spectralNorm <= 1.0)

  // Constant byte size across 25 updates
  const sizes = new Set()
  for (let step = 1; step <= 25; step++) {
    sizes.add(
      fmem.encodeFmem({
        dim,
        dtype: 'f32',
        inputDim: 384,
        stepCount: step,
        eq822: true,
        kind: 'intent',
        compatHash,
        labels,
        projectorSeed: 112,
        matrix: unitOpMat
      }).byteLength
    )
  }
  assert.equal(sizes.size, 1)

  // Tamper rejections
  const badMagic = new Uint8Array(f32Bytes)
  badMagic[0] = 0x58
  assert.throws(() => fmem.parseFmem(badMagic))

  const badCrc = new Uint8Array(f32Bytes)
  badCrc[70] ^= 0x01
  assert.throws(() => fmem.parseFmem(badCrc), /crc/i)
  assert.equal(fmem.inspectFmem(badCrc).crcValid, false)

  assert.throws(() => fmem.parseFmem(f32Bytes.subarray(0, 80)))
  assert.throws(() => fmem.parseFmem(f32Bytes, { expectedCompatHash: new Uint8Array(8).fill(0xaa) }))

  const forged = new Uint8Array(f32Bytes)
  const dv = new DataView(forged.buffer)
  dv.setFloat32(64, 2.5, true)
  dv.setUint32(48, utils.crc32(forged.subarray(64)), true)
  assert.throws(() => fmem.parseFmem(forged), /spectral|norm|exceed/i)

  const forgedInt8 = new Uint8Array(int8Bytes)
  new DataView(forgedInt8.buffer).setFloat32(24, 1.0, true)
  new DataView(forgedInt8.buffer).setUint32(48, utils.crc32(forgedInt8.subarray(64)), true)
  assert.throws(() => fmem.parseFmem(forgedInt8), /spectral|norm|exceed/i)
})

test('3c. Real WASM kernel verifyGolden() <= 1e-4 & 500-call 0 B linear memory growth', { skip: ALLOW_CI_MODEL_SKIP }, async () => {
  await withTempDirAsync(async tmpModels => {
    stageLocalModelDir(tmpModels)

    const script = `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import path from 'node:path';

      const trackedMemories = [];
      const trackInst = out => {
        const inst = out?.instance || out;
        if (inst?.exports?.memory instanceof WebAssembly.Memory) {
          trackedMemories.push(inst.exports.memory);
        }
        return out;
      };
      const origInstantiate = WebAssembly.instantiate.bind(WebAssembly);
      WebAssembly.instantiate = async (src, imp) => trackInst(await origInstantiate(src, imp));
      if (typeof WebAssembly.instantiateStreaming === 'function') {
        const origStreaming = WebAssembly.instantiateStreaming.bind(WebAssembly);
        WebAssembly.instantiateStreaming = async (src, imp) => trackInst(await origStreaming(src, imp));
      }

      const api = await import('@rosswaycaster/funcs');
      const { createFnc2Engine } = await import('./dist/fnc2.mjs');

      const lightBytes = new Uint8Array(fs.readFileSync(path.join(${JSON.stringify(tmpModels)}, 'light.base.func')));
      const ettinVocab = new Uint8Array(fs.readFileSync(path.join(${JSON.stringify(tmpModels)}, 'ettin.vocab.json')));
      const lightEngine = await createFnc2Engine({ modelBytes: lightBytes, vocabBytes: ettinVocab });
      const lightGolden = lightEngine.verifyGolden();
      assert.equal(lightGolden.ok, true, 'light verifyGolden failed: rc=' + lightGolden.rc + ' diff=' + lightGolden.maxAbsDiff);
      assert.ok(lightGolden.maxAbsDiff <= 2e-4, 'light maxAbsDiff > 2e-4: ' + lightGolden.maxAbsDiff);

      const intentBytes = new Uint8Array(fs.readFileSync(path.join(${JSON.stringify(tmpModels)}, 'intent.base.func')));
      const minilmVocab = new Uint8Array(fs.readFileSync(path.join(${JSON.stringify(tmpModels)}, 'minilm6.vocab.txt')));
      const intentEngine = await createFnc2Engine({ modelBytes: intentBytes, vocabBytes: minilmVocab });
      const intentGolden = intentEngine.verifyGolden();
      assert.equal(intentGolden.ok, true, 'intent verifyGolden failed: rc=' + intentGolden.rc + ' diff=' + intentGolden.maxAbsDiff);
      assert.ok(intentGolden.maxAbsDiff <= 1e-4, 'intent maxAbsDiff > 1e-4: ' + intentGolden.maxAbsDiff);

      api.configure({
        modelDir: ${JSON.stringify(tmpModels)},
        mirrors: ['http://127.0.0.1:1/unreachable/'],
        defaultTier: 'light',
        backend: 'wasm'
      });

      const bookingSchema = ${JSON.stringify(BOOKING_SCHEMA)};
      const bookingCart = new Uint8Array(fs.readFileSync('./cartridges/booking.func'));
      const editorCart = new Uint8Array(fs.readFileSync('./cartridges/editor.func'));

      const ext = await api.extract.create(bookingSchema, { tier: 'light', cartridge: bookingCart });
      const pal = await api.intent.create(['Delete Selection', 'Duplicate Selection', 'Group Layers', 'Undo'], {
        cartridge: editorCart,
        escalateBelow: 0.7
      });

      // Warmup
      await ext.run('Order ORD-100 for Maya Lin in Seattle 98101 on 2026-08-01.');
      await pal.run('get rid of this layer');
      await ext.learn('Leave at dock B', { field: 'specialInstructions', span: 'Leave at dock B' });
      await pal.learn('nuke frame', 'Delete Selection');

      assert.ok(trackedMemories.length >= 2);
      const memBefore = trackedMemories.map(m => m.buffer.byteLength);

      // 125 * 4 = 500 calls
      for (let i = 0; i < 125; i++) {
        await ext.run('Order ORD-' + (200 + i) + ' for Alex Park in Austin 78701 on 2026-09-02.');
        await pal.run('duplicate item ' + i);
        await ext.learn('Dock note ' + i, { field: 'specialInstructions', span: 'Dock note ' + i });
        await pal.learn('zap frame ' + (i % 8), 'Delete Selection');
      }

      const memAfter = trackedMemories.map(m => m.buffer.byteLength);
      assert.deepEqual(memAfter, memBefore, 'WASM linear memory grew: ' + memBefore + ' -> ' + memAfter);

      ext.dispose?.();
      pal.dispose?.();
      console.log(JSON.stringify({ lightDiff: lightGolden.maxAbsDiff, intentDiff: intentGolden.maxAbsDiff, memories: memBefore.length, bytes: memBefore }));
    `

    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, encoding: 'utf8' })
    assert.equal(res.status, 0, `500-call stability check failed:\n${res.stderr}\n${res.stdout}`)
    const out = JSON.parse(res.stdout.trim().split('\n').pop())
    assert.ok(out.lightDiff <= 2e-4)
    assert.ok(out.intentDiff <= 1e-4)
  })
})

// ---------------------------------------------------------------------------
// 4. 2-Mirror HTTP Failover (HF <-> GitHub Releases), Browser Skip & Air-Gapped Delivery
// ---------------------------------------------------------------------------

test('4a. 2-mirror failover (HF <-> GH), browser GitHub Release skip, fromCache, corrupt eviction, & air-gapped modelDir/modelBaseUrl', { skip: ALLOW_CI_MODEL_SKIP }, async () => {
  const models = await import('../dist/models.mjs')
  const { configure } = await import('@rosswaycaster/funcs')
  const srcDir = requireLocalModelDir()

  const lightBytes = new Uint8Array(fs.readFileSync(path.join(srcDir, 'light.base.func')))
  const vocabBytes = new Uint8Array(fs.readFileSync(path.join(srcDir, 'ettin.vocab.json')))
  const manifestText = readText('models.manifest.json')
  const manifestJson = JSON.parse(manifestText)

  assert.equal(manifestJson.mirrors?.length, 2, 'models.manifest.json must declare 2 ordered mirrors (Hugging Face + GitHub Releases)')
  assert.ok(manifestJson.mirrors.some(u => u.includes('huggingface.co/rosswaycaster/')), 'Manifest mirrors must include Hugging Face')
  assert.ok(manifestJson.mirrors.some(u => u.includes('github.com/rosswaycaster/funcs/releases/')), 'Manifest mirrors must include GitHub Releases')
  assert.equal(manifestJson.models.light.sha256, sha256Hex(lightBytes))

  // configure() validation checks
  assert.throws(() => configure({ defaultTier: 'ultra' }))
  assert.throws(() => configure({ backend: 'cuda' }))
  assert.throws(() => configure({ mirrors: [] }))
  assert.throws(() => configure({ mirrors: [''] }))

  const tamperedLight = new Uint8Array(lightBytes)
  tamperedLight[128] ^= 0xff
  const tamperedVocab = new Uint8Array(vocabBytes)
  tamperedVocab[16] ^= 0xff

  const fail500Server = await startStaticServer(new Map(), { failAllWith: 500 })
  const tamperServer = await startStaticServer(new Map([
    ['light.base.func', tamperedLight],
    ['ettin.vocab.json', tamperedVocab],
    ['models.manifest.json', Buffer.from(manifestText, 'utf8')]
  ]))
  const validHfServer = await startStaticServer(new Map([
    ['light.base.func', lightBytes],
    ['ettin.vocab.json', vocabBytes],
    ['models.manifest.json', Buffer.from(manifestText, 'utf8')]
  ]))
  const validGhServer = await startStaticServer(new Map([
    ['light.base.func', lightBytes],
    ['ettin.vocab.json', vocabBytes],
    ['models.manifest.json', Buffer.from(manifestText, 'utf8')]
  ]))

  const origConfig = { ...models.getConfig() }

  try {
    await withTempDirAsync(async tmpRoot => {
      // 4a-1) HF (500) -> GH (valid)
      const cacheA = path.join(tmpRoot, 'cache-a')
      fs.mkdirSync(cacheA, { recursive: true })
      configure({
        mirrors: [fail500Server.url, validGhServer.url],
        cacheDir: cacheA,
        modelDir: null,
        modelBaseUrl: null
      })
      const progressEvents = []
      const preA = await models.preload('light', { onProgress: ev => progressEvents.push(ev) })
      assert.ok(progressEvents.length >= 1, 'preload must emit onProgress')
      assert.ok(fail500Server.requests.length >= 1, 'mirrors[0] (HF 500) must be tried first')
      assert.ok(validGhServer.requests.length >= 2, 'mirrors[1] (GH valid) must serve model + vocab on HF 500')
      if (preA && typeof preA === 'object' && 'fromCache' in preA) assert.equal(preA.fromCache, false)

      // 4a-2) GH (tampered SHA-256) -> HF (valid)
      const cacheB = path.join(tmpRoot, 'cache-b')
      fs.mkdirSync(cacheB, { recursive: true })
      configure({
        mirrors: [tamperServer.url, validHfServer.url],
        cacheDir: cacheB,
        modelDir: null,
        modelBaseUrl: null
      })
      const resB = await models.resolveModelAssets('light')
      assert.ok(tamperServer.requests.length >= 1, 'mirrors[0] (tampered) must be tried first')
      assert.ok(validHfServer.requests.length >= 2, 'mirrors[1] (HF valid) must recover after SHA-256 tamper')
      assert.equal(sha256Hex(resB.modelBytes), sha256Hex(lightBytes))

      // 4b) Cache hit -> 0 HTTP requests & fromCache: true
      const hfCountBefore = validHfServer.requests.length
      const pre2 = await models.preload('light')
      if (pre2 && typeof pre2 === 'object' && 'fromCache' in pre2) assert.equal(pre2.fromCache, true)
      const res2 = await models.resolveModelAssets('light')
      assert.equal(res2.fromCache, true)
      assert.equal(validHfServer.requests.length, hfCountBefore, 'Cache hit must make 0 HTTP requests')

      // 4c) Corrupt cache eviction -> re-fetches cleanly
      const cachedLightPath = listFilesRec(cacheB, f => f.endsWith('light.base.func'))[0]
      assert.ok(cachedLightPath)
      const corrupted = fs.readFileSync(cachedLightPath)
      corrupted[256] ^= 0x55
      fs.writeFileSync(cachedLightPath, corrupted)

      const res3 = await models.resolveModelAssets('light')
      assert.equal(res3.fromCache, false)
      assert.equal(sha256Hex(res3.modelBytes), sha256Hex(lightBytes))
      assert.ok(validHfServer.requests.length > hfCountBefore)

      // 4d) All mirrors tampered -> rejects & leaves cacheDir clean
      const emptyCache = path.join(tmpRoot, 'tamper-cache')
      fs.mkdirSync(emptyCache, { recursive: true })
      configure({
        mirrors: [tamperServer.url],
        cacheDir: emptyCache,
        modelDir: null,
        modelBaseUrl: null
      })
      await assert.rejects(() => models.preload('light'), /sha-?256|hash|integrity|corrupt|mismatch/i)
      assert.equal(listFilesRec(emptyCache, f => f.endsWith('light.base.func')).length, 0)

      // 4e) Air-gapped modelDir & modelBaseUrl -> 0 external mirror requests
      const localModelDir = path.join(tmpRoot, 'local-models')
      fs.mkdirSync(localModelDir, { recursive: true })
      fs.copyFileSync(path.join(srcDir, 'light.base.func'), path.join(localModelDir, 'light.base.func'))
      fs.copyFileSync(path.join(srcDir, 'ettin.vocab.json'), path.join(localModelDir, 'ettin.vocab.json'))
      fs.writeFileSync(path.join(localModelDir, 'models.manifest.json'), manifestText, 'utf8')

      const hfBeforeAirgap = validHfServer.requests.length
      configure({
        modelDir: localModelDir,
        mirrors: ['http://127.0.0.1:1/unreachable/'],
        cacheDir: path.join(tmpRoot, 'unused-cache'),
        modelBaseUrl: null
      })
      const airgapDirRes = await models.resolveModelAssets('light')
      assert.equal(airgapDirRes.modelBytes.byteLength, lightBytes.byteLength)
      assert.equal(validHfServer.requests.length, hfBeforeAirgap)

      configure({
        modelDir: null,
        modelBaseUrl: validHfServer.url,
        mirrors: ['http://127.0.0.1:1/unreachable/'],
        cacheDir: path.join(tmpRoot, 'base-url-cache')
      })
      const airgapUrlRes = await models.resolveModelAssets('light')
      assert.equal(sha256Hex(airgapUrlRes.modelBytes), sha256Hex(lightBytes))
    })
  } finally {
    models.configure(origConfig)
    await fail500Server.close()
    await tamperServer.close()
    await validHfServer.close()
    await validGhServer.close()
  }
})

test('4b. Browser and Web Worker contexts automatically skip GitHub Releases mirrors and use Hugging Face / modelBaseUrl', () => {
  const makeProbe = mode => `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import crypto from 'node:crypto';

    if (${JSON.stringify(mode)} === 'window') {
      globalThis.window = globalThis;
      globalThis.document = { createElement: () => ({}) };
    } else if (${JSON.stringify(mode)} === 'worker-scope') {
      globalThis.WorkerGlobalScope = function WorkerGlobalScope() {};
      Object.defineProperty(globalThis, 'process', { value: undefined, configurable: true });
    } else {
      globalThis.self = { importScripts: () => {} };
      Object.defineProperty(globalThis, 'process', { value: undefined, configurable: true });
    }

    const manifest = JSON.parse(fs.readFileSync('./models.manifest.json', 'utf8'));
    const vocabText = '{"vocab":{}}';
    const vocabBytes = new Uint8Array(Buffer.from(vocabText, 'utf8'));
    manifest.vocabs.ettin.sha256 = crypto.createHash('sha256').update(vocabBytes).digest('hex');

    const fetchedUrls = [];
    globalThis.fetch = async (url) => {
      fetchedUrls.push(String(url));
      if (String(url).includes('github.com')) {
        throw new Error('Must skip GitHub Releases mirror in ${mode}: ' + url);
      }
      if (String(url).endsWith('ettin.vocab.json')) {
        return new Response(vocabBytes, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const models = await import('./dist/models.mjs');
    models.configure({
      modelBaseUrl: null,
      mirrors: [
        'https://github.com/rosswaycaster/funcs/releases/download/v0.1.0/',
        'https://huggingface.co/rosswaycaster/funcs-v0.1/resolve/main/'
      ]
    });
    try { await models.preload('light'); } catch {}
    assert.ok(fetchedUrls.every(u => !u.includes('github.com')), '${mode} must skip GitHub Release URLs: ' + fetchedUrls);
    assert.ok(fetchedUrls.some(u => u.includes('huggingface.co')), '${mode} must try Hugging Face mirror: ' + fetchedUrls);

    fetchedUrls.length = 0;
    models.configure({
      modelBaseUrl: 'https://selfhosted.example.com/funcs/',
      mirrors: [
        'https://github.com/rosswaycaster/funcs/releases/download/v0.1.0/',
        'https://huggingface.co/rosswaycaster/funcs-v0.1/resolve/main/'
      ]
    });
    try { await models.preload('light'); } catch {}
    assert.ok(fetchedUrls.some(u => u.startsWith('https://selfhosted.example.com/funcs/')), '${mode} must use modelBaseUrl: ' + fetchedUrls);
    assert.ok(fetchedUrls.every(u => !u.includes('github.com')), '${mode} must not hit GitHub Releases');
    console.log('OK');
  `
  for (const mode of ['window', 'worker-scope', 'import-scripts']) {
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', makeProbe(mode)], { cwd: ROOT, encoding: 'utf8' })
    assert.equal(res.status, 0, `Browser/Worker (${mode}) mirror skip probe failed:\n${res.stderr}\n${res.stdout}`)
    assert.equal(res.stdout.trim(), 'OK')
  }
})

// ---------------------------------------------------------------------------
// 5. extract.create() & intent.create() End-to-End Tests
// ---------------------------------------------------------------------------

test('Benchmark cartridges match their model dimensions and task schemas', async () => {
  const { parsePltcV2 } = await import('../dist/pltc-v2.mjs')
  const manifest = JSON.parse(readText('models.manifest.json'))
  for (const entry of Object.values(manifest.cartridges)) {
    const bytes = readBytes('cartridges/' + entry.file)
    assert.equal(bytes.length, entry.rawBytes)
    assert.equal(sha256Hex(bytes), entry.sha256, entry.file)
    assert.equal(entry.file, path.basename(entry.file))
    if (entry.file === entry.name + '.func') {
      assert.deepEqual(bytes, readBytes('cartridges/' + entry.base + '-' + entry.file))
    }
  }
  for (const [tier, dimension] of [['light', 256], ['standard', 384], ['pro', 512]]) {
    for (const [task, fields] of [['booking', 12], ['invoice', 14], ['support', 11]]) {
      const file = `cartridges/${tier}-${task}.func`
      const { header } = parsePltcV2(readBytes(file))
      assert.equal(header.dimS, dimension, file)
      assert.equal(header.numFields, fields, file)
    }
  }
})

test('5a. extract.create(): booking/invoice/support, UTF-16 spans, .learn(), swapCartridge < 2 ms, v1/webgpu reject', { skip: ALLOW_CI_MODEL_SKIP }, async () => {
  const api = await import('@rosswaycaster/funcs')
  const { getConfig } = await import('../dist/models.mjs')

  const bookingCart = readBytes('cartridges/booking.func')
  const invoiceCart = readBytes('cartridges/invoice.func')
  const supportCart = readBytes('cartridges/support.func')
  const editorCart = readBytes('cartridges/editor.func')
  const origConfig = { ...getConfig() }

  try {
    await withTempDirAsync(async tmpModels => {
      stageLocalModelDir(tmpModels)
      api.configure({
        modelDir: tmpModels,
        mirrors: ['http://127.0.0.1:1/unreachable/'],
        defaultTier: 'light',
        backend: 'wasm'
      })

      // booking.func
      const bookingExt = await api.extract.create(BOOKING_SCHEMA, { tier: 'light', cartridge: bookingCart })
      try {
        const bookingText =
          '📦 Order #ORD-5501 for Nadia Chen: reroute shipment to Portland, postal code 97209 on 2026-07-12. Priority rush handling requested. Special instructions: Leave at dock B.'
        const res = await bookingExt.run(bookingText)
        assertFuncEnvelope(res, 'booking-run')
        assert.equal(res.fields?.orderId, 'ORD-5501')
        const spans = collectSpanEntries(res.spans)
        assert.ok(spans.length >= 2)
        for (const sp of spans) assert.equal(bookingText.slice(sp.start, sp.end), sp.text)

        // Multi-field .learn() preservation + reload
        await bookingExt.learn(bookingText, {
          field: 'specialInstructions',
          span: 'Leave at dock B',
          notField: 'orderId'
        })
        const learned = await bookingExt.run(bookingText)
        assert.equal(learned.fields?.orderId, 'ORD-5501')
        assert.equal(learned.fields?.specialInstructions, 'Leave at dock B')

        const memBytes = bookingExt.exportMemory()
        assert.ok(memBytes.byteLength >= 4096 && memBytes.byteLength <= 17_500)
        const reloaded = await api.extract.create(BOOKING_SCHEMA, {
          tier: 'light',
          cartridge: bookingCart,
          memory: memBytes
        })
        try {
          const r2 = await reloaded.run(bookingText)
          assert.equal(r2.fields?.specialInstructions, 'Leave at dock B')
        } finally {
          reloaded.dispose?.()
        }

        // Cross-sentence retraction
        const retracted = await bookingExt.run(
          'Order ORD-100 was cancelled; actually ship ORD-200 to Chicago warehouse'
        )
        assert.notEqual(retracted.fields?.orderId, 'ORD-100')

        // swapCartridge() speed (< 2 ms) across booking -> invoice -> support
        const swapSamples = []
        for (const cart of [invoiceCart, supportCart, bookingCart, invoiceCart, supportCart]) {
          const t0 = performance.now()
          await bookingExt.swapCartridge(cart)
          swapSamples.push(performance.now() - t0)
        }
        swapSamples.sort((a, b) => a - b)
        assert.ok(swapSamples[2] < 2.0, `Median swapCartridge() ${swapSamples[2].toFixed(3)} ms >= 2 ms`)

        // Concurrent Promise.all on extract.create() & intent.create()
        const [cExt1, cExt2, cPal] = await Promise.all([
          api.extract.create(BOOKING_SCHEMA, { tier: 'light', cartridge: bookingCart }),
          api.extract.create(INVOICE_SCHEMA, { tier: 'light', cartridge: invoiceCart }),
          api.intent.create(['Delete Selection', 'Duplicate Selection', 'Group Layers', 'Undo'], { cartridge: editorCart })
        ])
        try {
          const [cr1, cr2, cr3] = await Promise.all([
            cExt1.run('Order ORD-811 for Sam Lee in Austin 78701 on 2026-08-01.'),
            cExt2.run('Invoice INV-909 from Acme Corp. Total $120.00.'),
            cPal.run('Make an exact copy of the selected card frame')
          ])
          assert.equal(cr1.fields?.orderId, 'ORD-811')
          assert.equal(cr2.fields?.invoiceNumber, 'INV-909')
          assert.equal(cr3.value, 'Duplicate Selection')
        } finally {
          cExt1.dispose?.()
          cExt2.dispose?.()
          cPal.dispose?.()
        }
      } finally {
        bookingExt.dispose?.()
      }

      // Check the base model without a cartridge. Reused extractors
      // should behave the same way, including after a temporary opt-out.
      const net30 = 'Invoice INV-2026-104 from Northstar Paper Co. Currency: USD. Subtotal $400.00, tax $32.00, total $432.00. Due 2026-05-15 under Net 30 terms. Status: unpaid.'
      const general = await api.extract.async(net30, INVOICE_SCHEMA, { tier: 'light' })
      assert.equal(general.status, 'resolved')
      assert.equal(general.fields.invoiceNumber, 'INV-2026-104')
      const id = general.spans.invoiceNumber
      assert.equal(net30.slice(id.start, id.end), 'INV-2026-104')
      const reusable = await api.extract.create(INVOICE_SCHEMA, { tier: 'light' })
      try {
        const original = await reusable.run(net30, { recoverMissing: false })
        assert.equal(original.status, 'partial')
        assert.deepEqual((await reusable.run(net30)).fields, general.fields)
        await reusable.learn(net30, { field: 'vendor', span: 'Northstar Paper Co.' })
        const learned = await reusable.run(net30)
        assert.deepEqual(learned.fields, (await reusable.run(net30, { recoverMissing: false })).fields)
        reusable.resetMemory()
        assert.deepEqual((await reusable.run(net30)).fields, general.fields)
      } finally {
        reusable.dispose()
      }

      const bounded = await api.extract.async(
        'Bill #INV-3341 from Kestrel Security: subtotal $600.00, no tax applies (do not add $48.00 tax), total $600.00, Due on receipt, not yet paid.',
        { ...INVOICE_SCHEMA, total: { ...INVOICE_SCHEMA.total, max: 500 } },
        { tier: 'light', cartridge: invoiceCart }
      )
      assert.equal(bounded.status, 'partial')
      assert.equal(bounded.fields.total, undefined)
      assert.equal(bounded.fields.invoiceNumber, 'INV-3341')

      // invoice.func & support.func direct smoke
      const invExt = await api.extract.create(INVOICE_SCHEMA, { tier: 'light', cartridge: invoiceCart })
      try {
        const invText = 'Invoice INV-2026-104 from Northstar Paper Co. Currency: USD. Subtotal $400.00, tax $32.00, total $432.00. Due 2026-05-15 under Net 30 terms.'
        const invRes = await invExt.run(invText)
        assertFuncEnvelope(invRes, 'invoice-run')
        assert.equal(invRes.fields?.invoiceNumber, 'INV-2026-104')
        for (const sp of collectSpanEntries(invRes.spans)) assert.equal(invText.slice(sp.start, sp.end), sp.text)
      } finally {
        invExt.dispose?.()
      }

      const supExt = await api.extract.create(SUPPORT_SCHEMA, { tier: 'light', cartridge: supportCart })
      try {
        const supText = 'Ticket INC-4410 from Elena Rostova (enterprise tier): severity critical in Billing Webhooks. Escalation needed immediately.'
        const supRes = await supExt.run(supText)
        assertFuncEnvelope(supRes, 'support-run')
        assert.equal(supRes.fields?.severity, 'critical')
        for (const sp of collectSpanEntries(supRes.spans)) assert.equal(supText.slice(sp.start, sp.end), sp.text)
      } finally {
        supExt.dispose?.()
      }

      // Rejections: v1 cartridge & explicit webgpu in Node
      await assert.rejects(
        () => api.extract.create(BOOKING_SCHEMA, { tier: 'light', cartridge: editorCart }),
        /v2|cartridge|version|compat/i
      )
      await assert.rejects(
        () => api.extract.create(BOOKING_SCHEMA, { tier: 'light', backend: 'webgpu' }),
        /webgpu|gpu|adapter|unavailable|unsupported/i
      )
    })
  } finally {
    api.configure(origConfig)
  }
})

test('5b. intent() & intent.create(): editor & commerce, disabled union, escalateBelow, retraction, negation, exclusions, .learn(), v2 reject', { skip: ALLOW_CI_MODEL_SKIP }, async () => {
  const api = await import('@rosswaycaster/funcs')
  const { getConfig } = await import('../dist/models.mjs')

  const editorCart = readBytes('cartridges/editor.func')
  const commerceCart = readBytes('cartridges/commerce.func')
  const bookingCart = readBytes('cartridges/booking.func')
  const origConfig = { ...getConfig() }

  try {
    await withTempDirAsync(async tmpModels => {
      stageLocalModelDir(tmpModels)
      api.configure({
        modelDir: tmpModels,
        mirrors: ['http://127.0.0.1:1/unreachable/'],
        defaultTier: 'light',
        backend: 'wasm'
      })

      // 1) editor.func
      const editorCmds = [
        { id: 'delete_selection', label: 'Delete Selection' },
        { id: 'duplicate_selection', label: 'Duplicate Selection' },
        { id: 'group_layers', label: 'Group Layers' },
        { id: 'flatten_image', label: 'Flatten Image', disabled: true },
        { id: 'flip_horizontal', label: 'Flip Horizontal' },
        { id: 'rotate_90_cw', label: 'Rotate 90° Clockwise' },
        { id: 'undo', label: 'Undo' }
      ]
      const palette = await api.intent.create(editorCmds, {
        cartridge: editorCart,
        disabled: [2], // config-level disabled (Group Layers)
        escalateBelow: 0.65
      })
      try {
        // Disabled union: static (3: Flatten Image) + config (2: Group Layers) + call (1: Duplicate Selection)
        const disStatic = await palette.run('Flatten Image', { disabled: [1] })
        assert.equal(disStatic.status, 'unavailable')
        assert.equal(disStatic.blocked, 3)

        const disCall = await palette.run('Duplicate Selection', { disabled: [1] })
        assert.equal(disCall.status, 'unavailable')
        assert.equal(disCall.blocked, 1)

        // Resolved + escalateBelow
        const okRes = await palette.run('Make an exact copy of the selected card frame')
        assertFuncEnvelope(okRes, 'editor-ok')
        assert.equal(okRes.status, 'resolved')
        assert.equal(okRes.value, 'Duplicate Selection')

        const escRes = await palette.run('Duplicate Selection', { escalateBelow: 0.9999 })
        assert.equal(escRes.status, 'escalate')
        assert.equal(escRes.route, 'escalate')
        assert.equal(escRes.value, null)

        // Mid-sentence retraction
        const retract = await palette.run('Rotate 90° Clockwise, wait no, Flip Horizontal instead')
        assert.equal(retract.status, 'resolved')
        assert.equal(retract.value, 'Flip Horizontal')

        // Negation trap
        const negTrap = await palette.run("Never delete the selected layer, don't touch anything")
        assert.notEqual(negTrap.value, 'Delete Selection')
        assert.equal(negTrap.status, 'unknown')

        // Option-name exclusion ("except ...")
        const excl = await palette.run('Delete or duplicate, except Delete Selection', { escalateBelow: 0 })
        assert.notEqual(excl.value, 'Delete Selection')

        // .learn() + reload via .mem.func
        await palette.learn('nuke this frame', 'delete_selection')
        const taught = await palette.run('nuke this frame')
        assert.equal(taught.status, 'resolved')
        assert.equal(taught.value, 'Delete Selection')

        const undoStillOk = await palette.run('Undo')
        assert.equal(undoStillOk.value, 'Undo')

        const memBytes = palette.exportMemory()
        assert.ok(memBytes.byteLength >= 4096 && memBytes.byteLength <= 17_500)
        const reloaded = await api.intent.create(editorCmds, {
          cartridge: editorCart,
          memory: memBytes,
          escalateBelow: 0.65
        })
        try {
          const recalled = await reloaded.run('nuke this frame')
          assert.equal(recalled.status, 'resolved')
          assert.equal(recalled.value, 'Delete Selection')
        } finally {
          reloaded.dispose?.()
        }
      } finally {
        palette.dispose?.()
      }

      // 2) commerce.func
      const comPalette = await api.intent.create(COMMERCE_COMMANDS, { cartridge: commerceCart })
      try {
        const comOk = await comPalette.run('Under $55/mo for a 12-person early-stage design startup needing Figma live sync')
        assertFuncEnvelope(comOk, 'commerce-ok')
        assert.equal(comOk.status, 'resolved')
        assert.equal(comOk.value, 'Team Creative Monthly')

        const comDis = await comPalette.run('Grandfathered legacy monthly enterprise contract with HIPAA')
        assert.equal(comDis.status, 'unavailable')
        assert.equal(comDis.blocked, 11)
      } finally {
        comPalette.dispose?.()
      }

      // 3) Reject v2 cartridge on intent.create()
      await assert.rejects(
        () => api.intent.create(['Delete Selection', 'Undo'], { cartridge: bookingCart }),
        /v1|cartridge|version|compat/i
      )
    })
  } finally {
    api.configure(origConfig)
  }
})

// ---------------------------------------------------------------------------
// 6. CLI (`bin/funcs.mjs pull | inspect | verify`)
// ---------------------------------------------------------------------------

test('Command matching respects precise targets, direction and explicit cancellations', { skip: ALLOW_CI_MODEL_SKIP }, async () => {
  const { intent, configure } = await import('@rosswaycaster/funcs')
  const { getConfig } = await import('../dist/models.mjs')
  const { PALETTE_COMMANDS } = await import('../site/data/demos.mjs')
  const old = getConfig()
  try {
    configure({ modelDir: requireLocalModelDir(), backend: 'wasm' })
    for (const cartridge of [undefined, readBytes('cartridges/editor.func')]) {
      const palette = await intent.create(PALETTE_COMMANDS, { cartridge })
      for (const [i, { label, disabled }] of PALETTE_COMMANDS.entries()) {
        const match = await palette.run(label)
        assert.equal(match.status, disabled ? 'unavailable' : 'resolved')
        assert.equal(disabled ? match.blocked : match.index, i)
        assert.equal((await palette.run(label, { disabled:[i] })).status, 'unavailable')
      }
      for (const text of ['Hide the selected layer', 'unlock layer', 'Align right', 'Delete Selection is not working',
        'Do not duplicate this', 'Delete all hidden layers', 'Export as JPG', 'Forget about duplicating this']) {
        assert.notEqual((await palette.run(text)).status, 'resolved', text)
      }
      palette.dispose()
    }
    const reply = await intent('Reply to just the sender', ['Archive Email', 'Delete Email', 'Mark as Read',
      'Mark as Unread', 'Flag for Follow-Up', 'Forward Email', 'Reply to Sender', 'Reply All'])
    assert.equal(reply.value, 'Reply to Sender')
  } finally { configure(old) }
})

test('Command training rejects leakage and keeps each class in an automatic split', async () => {
  const { prepareIntent } = await import('../dist/train-intent.mjs')
  const { intentExample: task } = await import('../dist/intent-example.mjs')
  const split = prepareIntent({ ...task, test: undefined })
  assert.equal(split.train.length + split.test.length, task.examples.length)
  for (const id of [null, ...task.commands.map(c => c.id)]) {
    assert.ok(split.train.some(r => r.output === id))
    assert.ok(split.test.some(r => r.output === id))
  }
  const row = { input: 'Mute   MY MIC ', output: 'mute' }
  for (const test of [[row], [null], null, [{ ...row, output: 'ghost' }],
    [{ input: 'Open Chat', output: null }], [{ ...row, group: 'bad' }]]) {
    assert.throws(() => prepareIntent({ ...task, test }))
  }
  assert.throws(() => prepareIntent({ ...task, commands: ['One','one'] }), /distinct/)
  assert.throws(() => prepareIntent({ ...task, commands: [...task.commands,'Other'] }), /examples for Other/)
  assert.equal(prepareIntent({ ...task, test: [] }).train.length, task.examples.length)
})

test('Intent CLI, Trainer and public palette agree offline, including rejection, reordered commands and memory',
  { skip: ALLOW_CI_MODEL_SKIP }, async () => {
    const api = await import('@rosswaycaster/funcs')
    const { getConfig } = await import('../dist/models.mjs')
    const { prepareIntent } = await import('../dist/train-intent.mjs')
    const { trainTier } = await import('../dist/train.mjs')
    const modelDir = requireLocalModelDir()
    const old = getConfig()
    try {
      api.configure({ modelDir, backend: 'wasm' })
      await withTempDirAsync(async cwd => {
        const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/funcs.mjs'), ...args],
          { cwd, encoding: 'utf8', env: { ...process.env, FUNCS_CACHE_DIR: cwd } })
        assert.equal(run('train', 'init', 'calls.json', '--intent').status, 0)
        assert.notEqual(run('train', 'init', 'calls.json', '--intent').status, 0)
        for (const flags of [['--augment'], ['--architecture','classic'], ['--tier','all']])
          assert.notEqual(run('train','calls.json',...flags).status, 0)
        const task = JSON.parse(fs.readFileSync(path.join(cwd, 'calls.json')))
        const cli = run('train', 'calls.json', '--model-dir', modelDir, '--json')
        assert.equal(cli.status, 0, cli.stderr)
        const { out, models: { intent: { trained } } } = JSON.parse(cli.stdout)
        assert.equal(trained.correct, 6)
        assert.equal(trained.unsupported, 3)
        assert.equal(trained.falseMatches, 0)
        assert.equal(trained.byCommand.chat.correct, 2)
        assert.equal(run('verify', out).status, 0)
        const { commands, options } = await import(pathToFileURL(path.join(out,'task.mjs')))
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'calls.mobile.json'))),
          { commands, files: { intent: 'intent-calls.func' } })
        const cartridge = fs.readFileSync(options().cartridge)
        const info = JSON.parse(run('inspect', fileURLToPath(options().cartridge), '--json').stdout)
        assert.deepEqual(info.commands, commands)
        assert.equal(info.trainingRows, task.examples.length)
        assert.equal(info.rejectionClasses, 1)
        assert.ok(!cartridge.includes(task.examples[0].input))
        // Relabel a supported request as negative only in the test split.
        task.test[0].output = null
        const model = await trainTier(prepareIntent(task), 'intent', () => {})
        assert.deepEqual(Buffer.from(model.bytes), cartridge)
        assert.equal(model.trained.falseMatches, 1)
        assert.equal(model.trained.precision, 5/6)
        assert.equal(model.trained.recall, 1)
        model.dispose()

        const swapped = commands.toReversed()
        const palette = await api.intent.create(swapped, { ...options(), disabled: [1] })
        assert.equal((await palette.run('Let me see the sidebar')).id, 'chat')
        assert.equal((await palette.run('Show me the chat', { disabled: [0] })).status, 'unavailable')
        assert.equal((await palette.run('Share my desktop', { disabled: [0] })).status, 'unavailable')
        assert.equal((await palette.run('Mute my mic', { escalateBelow: 1 })).status, 'escalate')
        for (const text of ['Do not mute me', 'How do I mute my mic?', 'Is my microphone muted?',
          'Unmute me', 'Mute everyone', 'Turn on my camera', 'Cancel that', 'Open chat or mute me']) {
          assert.equal((await palette.run(text)).status, 'unknown', text)
        }
        await palette.learn('lights out', 'mute')
        await assert.rejects(palette.learn('Unmute me', 'mute'), /rejection/)
        const memory = palette.exportMemory()
        palette.dispose()
        const learned = await api.intent.create(commands, { cartridge, memory })
        assert.equal((await learned.run('lights out')).id, 'mute')
        assert.equal((await learned.run('UNMUTE   me')).status, 'unknown')
        for (const [i, c] of commands.entries()) {
          assert.equal((await learned.run(c.label)).id, c.id)
          assert.equal((await learned.run(c.label, {disabled:[i]})).blocked, i)
          assert.equal((await api.intent(c.label, commands)).id, c.id)
        }
        learned.dispose()
        const wrong = commands.map(c => ({ ...c }))
        wrong[0].id = 'other'
        await assert.rejects(api.intent.create(wrong, options()), /mismatch/)
        cartridge[cartridge.length - 6] ^= 1
        await assert.rejects(api.intent.create(commands, { cartridge }), /CRC32/)
      })
    } finally { api.configure(old) }
  })

test('CLI trainer validates labels, preserves splits, and keeps augmentation local', async () => {
  const { prepareTask } = await import('../dist/train-task.mjs')
  const starter = JSON.parse(readText('bin/train/starter.json'))
  const task = prepareTask(starter, true)
  assert.ok(task.augmented > 0)
  assert.equal(task.train.length, starter.examples.length + task.augmented)
  assert.equal(task.test.length, starter.test.length)
  for (const row of task.train) {
    assert.ok(!starter.test.some(t => t.input === row.input))
    for (const span of row.labels) assert.equal(row.input.slice(span.start, span.end), span.text)
  }
  const implicit = prepareTask({ ...starter, test: undefined })
  assert.equal(implicit.train.length, 4)
  assert.equal(implicit.test.length, 2)
  const withoutTest = n => prepareTask({ schema: starter.schema, examples: starter.examples.slice(0, n) })
  const minimum = withoutTest(5)
  assert.equal(minimum.train.length, 4)
  assert.equal(minimum.test.length, 1)
  assert.throws(() => withoutTest(4), /5 or more examples/)
  assert.throws(() => prepareTask({ ...starter, test: [starter.examples[0]] }), /duplicates/)
  assert.throws(() => prepareTask({ ...starter, test: [] }), /must contain/)
  const examples = structuredClone(starter.examples)
  examples[0].input += ' Cedar Loop.'
  assert.throws(() => prepareTask({ ...starter, examples }), /more than once/)
  examples[0].spans = { trail: [18, 28] }
  assert.equal(prepareTask({ ...starter, examples }).train[0].labels[0].text, 'Cedar Loop')
  examples[0].output.trail = 'Never mentioned'
  assert.throws(() => prepareTask({ ...starter, examples }), /does not normalize/)
  const money = structuredClone(starter)
  money.schema.price = { type: 'money', unit: 'USD' }
  money.examples[0].input += ' Budget $450k.'
  money.examples[0].output.price = 450000
  assert.equal(prepareTask(money).train[0].labels.at(-1).text, '$450k')
})

test('CLI trains reusable cartridges offline and never trains on test labels', { skip: ALLOW_CI_MODEL_SKIP }, async () => {
  const modelDir = requireLocalModelDir()
  const tiers = ['standard', 'pro'].every(t => fs.existsSync(path.join(modelDir, t + '.base.func')))
    ? ['light', 'standard', 'pro'] : ['light']
  await withTempDirAsync(async cwd => {
    const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/funcs.mjs'), ...args],
      { cwd, encoding: 'utf8', env: { ...process.env, FUNCS_CACHE_DIR: cwd } })
    assert.equal(run('train', 'init').status, 0)
    assert.notEqual(run('train', 'init').status, 0)
    const result = run('train', 'task.json', '--model-dir', modelDir, '--tier', tiers.length > 1 ? 'all' : 'light', '--json')
    assert.equal(result.status, 0, result.stderr)
    const { out, models } = JSON.parse(result.stdout)
    assert.deepEqual(Object.keys(models), tiers)
    assert.equal(run('verify', out).status, 0)
    assert.match(run('train', 'task.json').stderr, /already exists/)
    const entry = path.join(out, 'task.mjs')
    const { schema, options } = await import(pathToFileURL(entry))
    const mobile = JSON.parse(fs.readFileSync(path.join(out, 'task.mobile.json'), 'utf8'))
    assert.equal(JSON.stringify(mobile.schema), JSON.stringify(schema))
    assert.deepEqual(mobile.files, Object.fromEntries(tiers.map(tier => [tier, tier + '-task.func'])))
    assert.throws(() => options('intent'), /Available tiers/)
    for (const tier of tiers) {
      const bytes = fs.readFileSync(options(tier).cartridge)
      assert.equal(bytes.length, models[tier].bytes)
      assert.ok(!bytes.includes('Cedar Loop'))
      assert.equal(models[tier].trained.correct, 4)
      assert.equal(models[tier].trained.returned, 4)
      assert.equal(models[tier].trained.expected, 4)
    }
    const api = await import('@rosswaycaster/funcs')
    const { getConfig } = await import('../dist/models.mjs')
    const old = getConfig()
    try {
      api.configure({ modelDir })
      const ex = await api.extract.create(schema, options())
      const { fields } = await ex.run('Hiked 9 miles on Silver Creek.')
      assert.deepEqual(fields, { trail: 'Silver Creek', miles: 9 })
      if (tiers.length > 1) await assert.rejects(ex.swapCartridge(options('pro').cartridge), /model tier/)
      ex.dispose()
      await assert.rejects(api.extract.create({ miles: schema.miles, trail: schema.trail }, options()), /schema mismatch/)
    } finally {
      api.configure(old)
    }
    const changed = JSON.parse(fs.readFileSync(path.join(cwd, 'task.json')))
    changed.test = [{ input: 'Cloudy afternoon', output: {} }]
    fs.writeFileSync(path.join(cwd, 'package.json'), '{"type":"commonjs"}')
    fs.writeFileSync(path.join(cwd, 'different.ts'), 'export default ' + JSON.stringify(changed) + ' as const')
    const repeat = run('train', 'different.ts', '--model-dir', modelDir, '--json')
    assert.equal(repeat.status, 0, repeat.stderr)
    const report = JSON.parse(repeat.stdout)
    assert.equal(report.models.light.trained.recall, null)
    assert.deepEqual(fs.readFileSync(path.join(report.out, 'light-different.func')), fs.readFileSync(options().cartridge))
    fs.copyFileSync(path.join(cwd, 'task.json'), path.join(cwd, 'invoice.json'))
    assert.equal(run('train', 'invoice.json', '--model-dir', modelDir).status, 0)
    assert.ok(fs.existsSync(path.join(cwd, 'invoice.trained/light-invoice.func')))
    assert.equal(run('verify', 'invoice.trained').status, 0)
    fs.copyFileSync(path.join(ROOT, 'cartridges/light-invoice.func'), path.join(cwd, 'invoice.trained/light-invoice.func'))
    assert.notEqual(run('verify', 'invoice.trained').status, 0)
  })
})

test('6a. CLI inspect & verify on checked-in cartridges and synthetic .mem.func', async () => {
  const fmem = await import('../dist/fmem.mjs')
  const utils = await import('../dist/utils.mjs')
  const cliPath = path.join(ROOT, 'bin/funcs.mjs')

  await withTempDirAsync(async tmpRoot => {
    const memPath = path.join(tmpRoot, 'sample.mem.func')
    fs.writeFileSync(
      memPath,
      fmem.encodeFmem({
        dim: 64,
        dtype: 'f32',
        inputDim: 256,
        stepCount: 3,
        eq822: true,
        kind: 'extract',
        compatHash: new Uint8Array(8),
        labels: ['orderId', 'customer'],
        projectorSeed: 114,
        matrix: utils.buildOrthonormalMatrix(64, 64, 7)
      })
    )

    for (const [label, target, expectedKind] of [
      ['cartridge-v2', path.join(ROOT, 'cartridges/booking.func'), 'cartridge'],
      ['cartridge-v1', path.join(ROOT, 'cartridges/editor.func'), 'cartridge'],
      ['memory', memPath, 'learn-memory']
    ]) {
      const inspJson = spawnSync(process.execPath, [cliPath, 'inspect', target, '--json'], { cwd: ROOT, encoding: 'utf8' })
      assert.equal(inspJson.status, 0, `inspect --json (${label}) failed:\n${inspJson.stderr}`)
      const info = JSON.parse(inspJson.stdout)
      assert.equal(info.kind, expectedKind)
      assert.equal(info.crcValid, true)
      assert.ok(!/\b(FNC2|PLTC|FMEM)\b/.test(inspJson.stdout), `CLI inspect --json must use clean public labels: ${inspJson.stdout}`)

      const inspText = spawnSync(process.execPath, [cliPath, 'inspect', target], { cwd: ROOT, encoding: 'utf8' })
      assert.equal(inspText.status, 0)
      assert.ok(!/\b(FNC2|PLTC|FMEM)\b/.test(inspText.stdout), `CLI inspect text must use clean public labels: ${inspText.stdout}`)
    }

    // verify on valid cartridge dir
    const cartDir = path.join(tmpRoot, 'carts')
    fs.mkdirSync(cartDir, { recursive: true })
    fs.copyFileSync(path.join(ROOT, 'cartridges/booking.func'), path.join(cartDir, 'booking.func'))
    fs.copyFileSync(path.join(ROOT, 'models.manifest.json'), path.join(cartDir, 'models.manifest.json'))
    const verifyOk = spawnSync(process.execPath, [cliPath, 'verify', cartDir], { cwd: ROOT, encoding: 'utf8' })
    assert.equal(verifyOk.status, 0, `verify failed:\n${verifyOk.stderr}`)

    // corrupt cartridge -> verify fails
    const badBuf = fs.readFileSync(path.join(cartDir, 'booking.func'))
    badBuf[128] ^= 0xff
    fs.writeFileSync(path.join(cartDir, 'booking.func'), badBuf)
    const verifyBad = spawnSync(process.execPath, [cliPath, 'verify', cartDir], { cwd: ROOT, encoding: 'utf8' })
    assert.notEqual(verifyBad.status, 0)

    // manifest path-traversal rejection in verify (../ in file)
    const travDir = path.join(tmpRoot, 'trav-verify')
    fs.mkdirSync(travDir, { recursive: true })
    fs.copyFileSync(path.join(ROOT, 'cartridges/booking.func'), path.join(travDir, 'booking.func'))
    fs.writeFileSync(
      path.join(travDir, 'models.manifest.json'),
      JSON.stringify({
        version: '0.1.0',
        models: { light: { tier: 'light', file: '../outside.func', vocabFile: '../outside.txt', sha256: '0'.repeat(64) } },
        vocabs: {},
        cartridges: { booking: { name: 'booking', file: 'booking.func', sha256: sha256Hex(readBytes('cartridges/booking.func')) } }
      })
    )
    const verifyTrav = spawnSync(process.execPath, [cliPath, 'verify', travDir], { cwd: ROOT, encoding: 'utf8' })
    assert.notEqual(verifyTrav.status, 0, 'funcs verify must reject ../ path traversal in manifest file/vocabFile')
  })
})

test('6b. CLI pull (single & multi-tier), inspect .base.func, & verify valid + corrupted', { skip: ALLOW_CI_MODEL_SKIP }, async () => {
  const cliPath = path.join(ROOT, 'bin/funcs.mjs')

  await withTempDirAsync(async tmpRoot => {
    const srcDir = path.join(tmpRoot, 'source')
    const outSingle = path.join(tmpRoot, 'out-single')
    const outMulti = path.join(tmpRoot, 'out-multi')
    fs.mkdirSync(srcDir, { recursive: true })
    stageLocalModelDir(srcDir)

    // Single tier pull
    const pullSingle = spawnSync(process.execPath, [cliPath, 'pull', 'light', '--source', srcDir, '--out', outSingle], {
      cwd: ROOT,
      encoding: 'utf8'
    })
    assert.equal(pullSingle.status, 0, `pull light failed:\n${pullSingle.stderr}\n${pullSingle.stdout}`)
    assert.ok(fs.existsSync(path.join(outSingle, 'light.base.func')))
    assert.ok(fs.existsSync(path.join(outSingle, 'ettin.vocab.json')))
    assert.ok(fs.existsSync(path.join(outSingle, 'models.manifest.json')))

    // A staged mirror supplies the larger cartridges, with legacy flat names intact.
    fs.cpSync(path.join(ROOT, 'cartridges'), srcDir, { recursive: true })
    const available = ['light', 'intent']
    for (const tier of ['standard', 'pro']) {
      const file = tier + '.base.func'
      const source = path.join(requireLocalModelDir(), file)
      if (fs.existsSync(source)) {
        fs.copyFileSync(source, path.join(srcDir, file))
        available.push(tier)
      }
    }
    const tierOut = path.join(tmpRoot, 'with-carts')
    const tierPull = spawnSync(process.execPath, [cliPath, 'pull', ...available, '--cartridges', '--source', srcDir, '--out', tierOut], { encoding: 'utf8' })
    assert.equal(tierPull.status, 0, tierPull.stderr)
    for (const entry of Object.values(JSON.parse(readText('models.manifest.json')).cartridges)) {
      if (available.includes(entry.base)) assert.equal(sha256Hex(fs.readFileSync(path.join(tierOut, entry.file))), entry.sha256)
    }
    const verifyCarts = () => spawnSync(process.execPath, [cliPath, 'verify', tierOut], { encoding: 'utf8' })
    assert.equal(verifyCarts().status, 0)
    fs.copyFileSync(path.join(tierOut, 'light-booking.func'), path.join(tierOut, 'light-invoice.func'))
    assert.match(verifyCarts().stderr, /FAIL light-invoice.func: SHA-256 mismatch/)

    // Multi-tier pull (light intent)
    const pullMulti = spawnSync(process.execPath, [cliPath, 'pull', 'light', 'intent', '--source', srcDir, '--out', outMulti], {
      cwd: ROOT,
      encoding: 'utf8'
    })
    assert.equal(pullMulti.status, 0, `pull light intent failed:\n${pullMulti.stderr}\n${pullMulti.stdout}`)
    for (const f of ['light.base.func', 'ettin.vocab.json', 'intent.base.func', 'minilm6.vocab.txt', 'models.manifest.json']) {
      assert.ok(fs.existsSync(path.join(outMulti, f)), `Multi-tier pull missing ${f}`)
    }

    const inspBase = spawnSync(process.execPath, [cliPath, 'inspect', path.join(outMulti, 'light.base.func'), '--json'], {
      cwd: ROOT,
      encoding: 'utf8'
    })
    assert.equal(inspBase.status, 0)
    const baseInfo = JSON.parse(inspBase.stdout)
    assert.equal(baseInfo.kind, 'base-model')
    assert.equal(baseInfo.format, 'base-func-v2')
    assert.equal(baseInfo.crcValid, true)

    const verifyOk = spawnSync(process.execPath, [cliPath, 'verify', outMulti], { cwd: ROOT, encoding: 'utf8' })
    assert.equal(verifyOk.status, 0, `verify outMulti failed:\n${verifyOk.stderr}`)

    // Corrupt light.base.func -> verify fails
    const bytes = fs.readFileSync(path.join(outMulti, 'light.base.func'))
    bytes[512] ^= 0xff
    fs.writeFileSync(path.join(outMulti, 'light.base.func'), bytes)
    const verifyBad = spawnSync(process.execPath, [cliPath, 'verify', outMulti], { cwd: ROOT, encoding: 'utf8' })
    assert.notEqual(verifyBad.status, 0)
  })
})

// ---------------------------------------------------------------------------
// 7. All 3 Offline Examples (`examples/*.mjs`)
// ---------------------------------------------------------------------------

test('7. All 3 examples/*.mjs execute offline (FUNCS_CACHE_DIR) with exit 0', { skip: ALLOW_CI_MODEL_SKIP }, async () => {
  await withTempDirAsync(async tmpCache => {
    stageLocalModelDir(tmpCache)
    for (const exRel of [
      'examples/extract.mjs',
      'examples/intent-learn.mjs',
      'examples/cartridge-swap.mjs'
    ]) {
      const exPath = path.join(ROOT, exRel)
      assert.ok(fs.existsSync(exPath), `Missing example: ${exRel}`)
      const res = spawnSync(process.execPath, [exPath], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, FUNCS_CACHE_DIR: tmpCache }
      })
      assert.equal(res.status, 0, `${exRel} failed (exit ${res.status}):\n${res.stderr}\n${res.stdout}`)
    }
  })
})

// ---------------------------------------------------------------------------
// 8. Release Staging Script (`scripts/stage-release-assets.mjs`)
// ---------------------------------------------------------------------------

test('8. scripts/stage-release-assets.mjs works with temp mock --source / --cache fixtures (no hardcoded external repo)', async () => {
  const stageScript = path.join(ROOT, 'scripts/stage-release-assets.mjs')
  assert.ok(fs.existsSync(stageScript), 'Missing scripts/stage-release-assets.mjs')

  await withTempDirAsync(async tmpRoot => {
    const mockSource = path.join(tmpRoot, 'mock-source')
    const mockCache = path.join(tmpRoot, 'mock-cache')
    const mockOut = path.join(tmpRoot, 'release-out')
    fs.mkdirSync(path.join(mockSource, 'cartridges'), { recursive: true })
    fs.mkdirSync(mockCache, { recursive: true })

    // Create synthetic files and a matching mock manifest so this runs 100% offline in CI on ubuntu-latest
    const makeEntry = (name, data) => {
      const u8 = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
      return { file: name, bytes: u8, sha256: sha256Hex(u8), rawBytes: u8.byteLength, gzip9Bytes: u8.byteLength }
    }

    const ettinVocab = makeEntry('ettin.vocab.json', '{"vocab":{}}')
    const minilmVocab = makeEntry('minilm6.vocab.txt', '[PAD]\n[CLS]\n[SEP]\n')
    const lightBase = makeEntry('light.base.func', 'mock-light-base')
    const stdBase = makeEntry('standard.base.func', 'mock-standard-base')
    const proBase = makeEntry('pro.base.func', 'mock-pro-base')
    const intentBase = makeEntry('intent.base.func', 'mock-intent-base')

    fs.writeFileSync(path.join(mockSource, ettinVocab.file), ettinVocab.bytes)
    fs.writeFileSync(path.join(mockSource, minilmVocab.file), minilmVocab.bytes)
    fs.writeFileSync(path.join(mockSource, lightBase.file), lightBase.bytes)
    fs.writeFileSync(path.join(mockCache, stdBase.file), stdBase.bytes)
    fs.writeFileSync(path.join(mockCache, proBase.file), proBase.bytes)
    fs.writeFileSync(path.join(mockSource, intentBase.file), intentBase.bytes)

    const cartEntries = {}
    for (const cName of ['booking', 'invoice', 'support', 'editor', 'commerce']) {
      const raw = fs.readFileSync(path.join(ROOT, 'cartridges', `${cName}.func`))
      fs.writeFileSync(path.join(mockSource, 'cartridges', `${cName}.func`), raw)
      cartEntries[cName] = {
        name: cName,
        file: `${cName}.func`,
        rawBytes: raw.byteLength,
        gzip9Bytes: raw.byteLength,
        sha256: sha256Hex(raw)
      }
    }

    const mockManifest = {
      version: '0.1.0',
      mirrors: [
        'https://huggingface.co/rosswaycaster/funcs-v0.1/resolve/main/',
        'https://github.com/rosswaycaster/funcs/releases/download/v0.1.0/'
      ],
      vocabs: {
        ettin: { file: ettinVocab.file, rawBytes: ettinVocab.rawBytes, sha256: ettinVocab.sha256 },
        minilm6: { file: minilmVocab.file, rawBytes: minilmVocab.rawBytes, sha256: minilmVocab.sha256 }
      },
      models: {
        light: { tier: 'light', file: lightBase.file, vocab: 'ettin', vocabFile: ettinVocab.file, sha256: lightBase.sha256 },
        standard: { tier: 'standard', file: stdBase.file, vocab: 'ettin', vocabFile: ettinVocab.file, sha256: stdBase.sha256 },
        pro: { tier: 'pro', file: proBase.file, vocab: 'ettin', vocabFile: ettinVocab.file, sha256: proBase.sha256 },
        intent: { tier: 'intent', file: intentBase.file, vocab: 'minilm6', vocabFile: minilmVocab.file, sha256: intentBase.sha256 }
      },
      cartridges: cartEntries
    }
    const mockManifestPath = path.join(tmpRoot, 'mock.manifest.json')
    fs.writeFileSync(mockManifestPath, JSON.stringify(mockManifest, null, 2))

    const res = spawnSync(
      process.execPath,
      [stageScript, '--source', mockSource, '--cache', mockCache, '--out', mockOut, '--manifest', mockManifestPath],
      { cwd: ROOT, encoding: 'utf8' }
    )
    assert.equal(res.status, 0, `stage-release-assets.mjs failed:\n${res.stderr}\n${res.stdout}`)

    for (const expected of [
      'models.manifest.json',
      'light.base.func',
      'standard.base.func',
      'pro.base.func',
      'intent.base.func',
      'ettin.vocab.json',
      'minilm6.vocab.txt',
      'booking.func',
      'invoice.func',
      'support.func',
      'editor.func',
      'commerce.func'
    ]) {
      assert.ok(fs.existsSync(path.join(mockOut, expected)), `Staged release dir missing ${expected}`)
    }

    // Tamper check: corrupting a source file must cause stage-release-assets.mjs to fail
    fs.writeFileSync(path.join(mockSource, lightBase.file), Buffer.from('corrupted-bytes'))
    const failRes = spawnSync(
      process.execPath,
      [stageScript, '--source', mockSource, '--cache', mockCache, '--out', path.join(tmpRoot, 'release-fail'), '--manifest', mockManifestPath],
      { cwd: ROOT, encoding: 'utf8' }
    )
    assert.notEqual(failRes.status, 0, 'stage-release-assets.mjs must fail on SHA-256 mismatch')

    // Path traversal check: ../ in manifest file must fail
    const travManifestPath = path.join(tmpRoot, 'trav.manifest.json')
    fs.writeFileSync(travManifestPath, JSON.stringify({
      version: '0.1.0',
      vocabs: {},
      models: { light: { tier: 'light', file: '../escape.base.func', sha256: '0'.repeat(64) } },
      cartridges: {}
    }))
    const travStage = spawnSync(
      process.execPath,
      [stageScript, '--source', mockSource, '--out', path.join(tmpRoot, 'release-trav'), '--manifest', travManifestPath],
      { cwd: ROOT, encoding: 'utf8' }
    )
    assert.notEqual(travStage.status, 0, 'stage-release-assets.mjs must reject ../ path traversal')
  })
})
