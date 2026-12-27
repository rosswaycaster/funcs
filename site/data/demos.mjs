// Verified product fixtures, playground presets, and API reference for funcs.com.
// Zero external network URLs; zero internal research jargon; single unified funcs.com brand.

export const HERO_DEMOS = {
  extract: {
    id: 'extract',
    label: 'extract',
    inputLabel: 'INPUT NOTE',
    input: 'Contact nadia@northstar.io, budget 250 USD, timeout 2h30m, due 2026-07-12, priority: high',
    schema: {
      contact: { type: 'email', required: true },
      budget: { type: 'money', unit: 'USD', required: true },
      timeout: { type: 'duration', unit: 's' },
      dueDate: { type: 'date', required: true },
      priority: { type: 'enum', values: ['low', 'medium', 'high'] }
    },
    filename: 'hero-extract.ts',
    codeSnippet: `import { extract } from '@rosswaycaster/funcs'

const result = extract(note, {
  contact: { type: 'email', required: true },
  budget: {
    type: 'money',
    unit: 'USD',
    required: true
  },
  timeout: { type: 'duration', unit: 's' },
  dueDate: { type: 'date', required: true },
  priority: {
    type: 'enum',
    values: ['low', 'medium', 'high']
  }
})`,
    fullCode: `import { extract } from '@rosswaycaster/funcs'

const note = 'Contact nadia@northstar.io, budget 250 USD, timeout 2h30m, due 2026-07-12, priority: high'

const result = extract(note, {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD', required: true },
  timeout: { type: 'duration', unit: 's' },
  dueDate: { type: 'date', required: true },
  priority: { type: 'enum', values: ['low', 'medium', 'high'] }
})

console.log(result.status) // 'resolved'
console.log(result.fields) // { contact, budget: 250, timeout: 9000, dueDate, priority }
console.log(result.spans)  // exact UTF-16 character offsets in note`
  },
  intent: {
    id: 'intent',
    label: 'intent',
    inputLabel: 'COMMAND INPUT',
    input: 'Make an exact copy of the selected card frame',
    filename: 'hero-intent.ts',
    codeSnippet: `import { intent } from '@rosswaycaster/funcs'

const palette = await intent.create(commands, {
  cartridge: '/cartridges/editor.func',
  escalateBelow: 0.7
})

const match = await palette.run(query)`,
    fullCode: `import { intent } from '@rosswaycaster/funcs'

const commands = [
  { id: 'duplicate_selection', label: 'Duplicate Selection' },
  { id: 'flatten_image', label: 'Flatten Image', disabled: true },
  { id: 'delete_selection', label: 'Delete Selection' }
]

const palette = await intent.create(commands, {
  cartridge: '/cartridges/editor.func',
  escalateBelow: 0.7
})

const match = await palette.run('Make an exact copy of the selected card frame')
console.log(match.status, match.value) // 'resolved', 'Duplicate Selection'`
  }
}

export const SYNC_EXTRACT_SCHEMA = {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD', required: true },
  timeout: { type: 'duration', unit: 's' },
  dueDate: { type: 'date', required: true },
  priority: { type: 'enum', values: ['low', 'medium', 'high'] }
}

export const SYNC_EXTRACT_PRESETS = [
  {
    label: 'Handoff note (emoji-safe)',
    text: '🚀 Contact nadia@northstar.io, budget 250 USD, timeout 2h30m, due 2026-07-12, priority: high'
  },
  {
    label: 'Slack request',
    text: 'Send details to dev@acme.io — cap spend at 1,200 USD, SLA 45m, ship by 2026-08-15, priority medium.'
  },
  {
    label: 'Negated & uncertain (refuses safely)',
    text: 'Not 50 USD and not high priority, maybe somewhere around 100 USD to 200 USD later.'
  }
]

// Real schemas matched 1:1 to compiled /funcs/{booking,invoice,support}.func cartridges
export const CARTRIDGE_DOMAINS = [
  {
    id: 'booking',
    label: 'Shipping & Bookings',
    file: 'booking.func',
    url: '/cartridges/booking.func',
    sizeLabel: '100 KB',
    schema: {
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
    },
    presets: [
      {
        label: 'Reroute shipment',
        text: 'Order #ORD-5501 for Nadia Chen: reroute shipment to Portland, postal code 97209 on 2026-07-12. Priority rush handling requested. Special instructions: Leave at dock B.'
      },
      {
        label: 'Nested item edits',
        text: 'Modify order BK-3044 for David Okafor (action: update): add 4 of SKU-102 (Thermal Labels) and remove 1 of SKU-889 (Barcode Scanner). Deliver to Austin, ZIP 78701 on 2026-08-03. Special instructions: Call receiving desk 15 minutes prior.'
      },
      {
        label: 'Mid-sentence correction',
        text: '📦 Order ORD-7710 for Hannah Berg: reschedule delivery to 2026-09-02, wait no make that 2026-09-09 in Seattle (98101).'
      },
      {
        label: 'No order (safe refusal)',
        text: 'Just checking our warehouse holiday hours for December — we have not placed any shipment or order change yet.'
      }
    ],
    learnDefault: { field: 'specialInstructions', span: 'Leave at dock B', notField: 'orderId' }
  },
  {
    id: 'invoice',
    label: 'Invoices & Receipts',
    file: 'invoice.func',
    url: '/cartridges/invoice.func',
    sizeLabel: '101 KB',
    schema: {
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
    },
    presets: [
      {
        label: 'Receipt with line items',
        text: 'Receipt #RCP-8812 from Harbor Café Supply (USD), paid in full: 3 x Espresso Filter Packs @ $18.00 = $54.00; 2 x Oat Milk Cases @ $24.00 = $48.00. Subtotal $102.00, tax $8.16, total $110.16. Notes: Deliver to kitchen counter.'
      },
      {
        label: 'Net 30 invoice',
        text: 'Invoice INV-2026-104 from Northstar Paper Co. Currency: USD. Subtotal $400.00, tax $32.00, total $432.00. Due 2026-05-15 under Net 30 terms. Status: unpaid.'
      },
      {
        label: 'Negated tax withheld',
        text: 'Bill #INV-3341 from Kestrel Security: subtotal $600.00, no tax applies (do not add $48.00 tax), total $600.00, Due on receipt, not yet paid.'
      },
      {
        label: 'Draft estimate (refusal)',
        text: 'Draft estimate only: thinking about hiring a vendor next quarter, maybe around $1,200 to $1,500 total, no invoice issued yet.'
      }
    ],
    learnDefault: { field: 'notes', span: 'Deliver to kitchen counter', notField: 'vendor' }
  },
  {
    id: 'support',
    label: 'Support Tickets',
    file: 'support.func',
    url: '/cartridges/support.func',
    sizeLabel: '100 KB',
    schema: {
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
    },
    presets: [
      {
        label: 'Incident with affected systems',
        text: 'Case #SUP-912 reported by Marcus Vance (pro): high severity in API Gateway. Affected systems: auth-proxy in us-east-1 (ERR_502) and token-issuer in eu-west-1 (ERR_504). Workaround exists by retrying; do not escalate. Summary: intermittent gateway timeouts during peak sync.'
      },
      {
        label: 'Critical escalation',
        text: 'Ticket INC-4410 from Elena Rostova (enterprise tier): severity critical in Billing Webhooks. No workaround available; escalation needed immediately.'
      },
      {
        label: 'Emoji & Unicode safety',
        text: '🚨 Ticket #INC-808 — Reporter: Zoë Müller (enterprise). Area: SSO SAML 🔐. Severity: high. Affected: idp-bridge in eu-central-1 (SAML_401). Escalation needed.'
      },
      {
        label: 'Not an incident (refusal)',
        text: 'Thanks for the quick webinar yesterday! No bugs or outages to report right now, just wanted to say hi to the team.'
      }
    ],
    learnDefault: { field: 'summary', span: 'intermittent gateway timeouts during peak sync', notField: 'productArea' }
  }
]

// 14 Command Palette actions (matched to /funcs/editor.func)
export const PALETTE_COMMANDS = [
  { id: 'duplicate_selection', label: 'Duplicate Selection', shortcut: '⌘D', description: 'Clone the selected frame or layer', disabled: false },
  { id: 'group_layers', label: 'Group Layers', shortcut: '⌘G', description: 'Combine selected layers into a group', disabled: false },
  { id: 'ungroup_selection', label: 'Ungroup Selection', shortcut: '⇧⌘G', description: 'Dissolve a grouped folder into separate layers', disabled: false },
  { id: 'align_left', label: 'Align Left', shortcut: '⌥A', description: 'Snap selected objects to their left edge', disabled: false },
  { id: 'distribute_horizontally', label: 'Distribute Horizontally', shortcut: '⌃⌥H', description: 'Space three or more objects evenly', disabled: false },
  { id: 'bring_to_front', label: 'Bring to Front', shortcut: ']', description: 'Move selected element to the top', disabled: false },
  { id: 'send_to_back', label: 'Send to Back', shortcut: '[', description: 'Push selected element to the bottom', disabled: false },
  { id: 'export_png', label: 'Export as PNG', shortcut: '⇧⌘E', description: 'Download the selected frame as PNG', disabled: false },
  { id: 'export_svg', label: 'Export as SVG', shortcut: '', description: 'Download the selected graphic as SVG', disabled: false },
  { id: 'flatten_image', label: 'Flatten Image', shortcut: '', description: 'Merge all visible layers into one bitmap', disabled: true },
  { id: 'flip_horizontal', label: 'Flip Horizontal', shortcut: '⇧H', description: 'Mirror the selected artwork left-to-right', disabled: false },
  { id: 'rotate_90_cw', label: 'Rotate 90° Clockwise', shortcut: '', description: 'Turn the selected layer 90 degrees clockwise', disabled: false },
  { id: 'lock_layer', label: 'Lock Layer', shortcut: '⇧⌘L', description: 'Freeze the selected layer against edits', disabled: false },
  { id: 'delete_selection', label: 'Delete Selection', shortcut: '⌫', description: 'Remove selected elements from the canvas', disabled: false }
]

export const INTENT_PRESETS = [
  { label: 'Copy this card', q: 'Make an exact copy of the selected card frame' },
  { label: 'Disabled guard', q: 'Flatten all visible layers down into one bitmap image' },
  { label: 'Mid-sentence change', q: 'Turn the badge 90 degrees clockwise, wait no, mirror it left to right instead' },
  { label: 'Ambiguous query', q: 'Export the selected artboard as an image file' },
  { label: 'Negation ("never delete")', q: "Never delete the selected layer, don't touch anything" }
]

// Sample fixture for @rosswaycaster/funcs/core resolve, targets, pipe, and compose sandboxes
export const ITEMS = [
  { id: 'basic', name: 'Basic', tier: 'Starter', type: 'plan', price: 10 },
  { id: 'pro', name: 'Pro', tier: 'Growth', type: 'plan', price: 40 },
  { id: 'team', name: 'Team', tier: 'Scale', type: 'plan', price: 80 },
  { id: 'enterprise', name: 'Enterprise', tier: 'Custom', type: 'plan', price: 200 }
]

export const COMPARE_BEFORE = `// Cloud LLM wrapper for a single form parser
const res = await fetch('/api/parse-order', {
  method: 'POST',
  body: JSON.stringify({ text })
})
// Backend: API key, prompt string, JSON.parse retry loop
// ~800 ms network wait · per-token bill · can invent values`

export const COMPARE_AFTER = `import { extract } from '@rosswaycaster/funcs'

const booking = await extract.create(orderSchema, {
  cartridge: '/cartridges/booking.func' // optional 100 KB boost
})
const result = await booking.run(text)
// Local WebGPU / WASM · ~12–65 ms · $0 · exact UTF-16 spans`

export const SETUP_SNIPPETS = {
  zeroConfig: `import { extract, intent } from '@rosswaycaster/funcs'

// Base models download lazily from verified mirrors and cache locally
const res = await extract.async(emailText, invoiceSchema, {
  tier: 'light',       // 'light' (8.3 MB) | 'standard' (15.3 MB) | 'pro' (32.1 MB)
  escalateBelow: 0.75  // hand uncertain cases to your cloud LLM
})`,

  selfHost: `# 1. Install the < 140 KB zero-dependency library
npm install @rosswaycaster/funcs

# 2. Pull SHA-256 verified weights into your own public/ or models/ folder
npx @rosswaycaster/funcs pull light --out ./public/funcs
npx @rosswaycaster/funcs verify ./public/funcs

# 3. Point Funcs at your own origin — zero external requests ever
import { configure, preload } from '@rosswaycaster/funcs'

configure({ modelBaseUrl: '/funcs' })       // Browser
configure({ modelDir: './models/funcs' })   // Node 24+
await preload('light', { onProgress: ({ percent }) => updateBar(percent) })`,

  userMemory: `import { intent } from '@rosswaycaster/funcs'

const palette = await intent.create(commands, {
  cartridge: '/cartridges/editor.func',
  memory: savedUserBytes // load user's 16 KB .mem.func from DB or localStorage
})

// User teaches personal slang — updates in ~19 µs, fixed size forever
await palette.learn('nuke this frame', 'delete_selection')

// Export compact Uint8Array (4–16 KB) to save per user or tenant
const memBytes = palette.exportMemory()`
}

export const CLI_SNIPPETS = {
  pullAndVerify: `# Download SHA-256 verified weights (Hugging Face Hub -> GitHub Releases failover)
npx @rosswaycaster/funcs pull light intent --out ./public/funcs --cartridges

# Inspect any .base.func, .func, or .mem.func binary header and CRC32
npx @rosswaycaster/funcs inspect ./public/funcs/booking.func

# Verify all downloaded weights and manifests in a directory
npx @rosswaycaster/funcs verify ./public/funcs`,

  configureAndPreload: `import { configure, preload } from '@rosswaycaster/funcs'

configure({
  modelBaseUrl: '/funcs',
  defaultTier: 'light',
  backend: 'auto' // WebGPU with automatic Rust WASM SIMD128 fallback
})

await preload('light', {
  onProgress: ({ percent, phase }) => {
    console.log(\`\${phase}: \${percent}%\`)
  }
})`
}

// API Reference: 4 primary exports from '@rosswaycaster/funcs' + 9 secondary helpers from '@rosswaycaster/funcs/core' (13 total)
export const API_DOCS = [
  {
    id: 'extract',
    name: 'extract',
    category: 'Primary API',
    badge: 'Sync + Lazy AI',
    tagline: 'Pull typed JSON and exact UTF-16 character spans from messy text.',
    signature: `extract(text: string, schema: ExtractSchema, options?: ExtractOptions): ExtractResult
extract.async(text: string, schema: ExtractSchema, options?: ExtractAsyncOptions): Promise<ExtractResult>
extract.create(schema: ExtractSchema, options?: ExtractAsyncOptions): Promise<ExtractorInstance>`,
    example: `import { extract } from '@rosswaycaster/funcs'

// 1. Synchronous Tier 0 (< 1 ms, 0 MB downloaded)
const syncRes = extract(note, schema)

// 2. Compiled domain cartridge (~100 KB, .learn() + .swapCartridge())
const extractor = await extract.create(bookingSchema, {
  tier: 'light',
  cartridge: '/cartridges/booking.func',
  escalateBelow: 0.75
})
const res = await extractor.run(emailText)`,
    options: [
      ['tier', "'light' | 'standard' | 'pro'", 'Base model size tier for async extraction (8.3 MB, 15.3 MB, or 32.1 MB gz).'],
      ['cartridge', 'BinarySource', 'Optional ~100 KB domain-tuned .func URL, path, or Uint8Array.'],
      ['memory', 'BinarySource', 'Optional 4–16 KB .mem.func per-user correction memory.'],
      ['escalateBelow', 'number', 'Confidence threshold below which route becomes "escalate".'],
      ['backend', "'auto' | 'webgpu' | 'wasm'", 'Select WebGPU with WASM SIMD128 fallback or force a backend.']
    ],
    tryMode: 'sync',
    sampleInput: 'Contact nadia@northstar.io, budget 250 USD, timeout 2h30m, due 2026-07-12, priority: high'
  },
  {
    id: 'intent',
    name: 'intent',
    category: 'Primary API',
    badge: 'Lazy AI',
    tagline: 'Route natural language to app commands, block disabled actions, and learn slang locally.',
    signature: `intent(text: string, options: CommandInput[], config?: SemanticConfig): Promise<SemanticResult>
intent.create(commands: CommandInput[], config?: SemanticConfig): Promise<IntentPaletteInstance>`,
    example: `import { intent } from '@rosswaycaster/funcs'

const palette = await intent.create([
  { id: 'duplicate', label: 'Duplicate Selection' },
  { id: 'flatten', label: 'Flatten Image', disabled: true },
  { id: 'delete', label: 'Delete Selection' }
], { cartridge: '/cartridges/editor.func', escalateBelow: 0.7 })

const match = await palette.run('copy this card')
await palette.learn('nuke this frame', 'delete')`,
    options: [
      ['commands', 'CommandInput[]', 'Array of 1–32 strings or { id, label, disabled, description } command descriptors.'],
      ['cartridge', 'BinarySource', 'Optional compiled .func cartridge such as /cartridges/editor.func.'],
      ['memory', 'BinarySource', 'Optional .mem.func file restoring learned phrases.'],
      ['disabled', 'number[]', 'Zero-based indices of commands currently disabled in UI state.'],
      ['escalateBelow', 'number', 'Returns status/route "escalate" when top confidence is below threshold.']
    ],
    tryMode: 'lazy',
    sampleInput: 'Make an exact copy of the selected card frame'
  },
  {
    id: 'configure',
    name: 'configure',
    category: 'Primary API',
    badge: 'Sync',
    tagline: 'Configure self-hosted URLs, air-gapped directories, cache location, mirror order, and compute backend.',
    signature: `configure(options?: {
  modelBaseUrl?: string | null
  modelDir?: string | null
  cacheDir?: string | null
  mirrors?: string[]
  defaultTier?: 'light' | 'standard' | 'pro'
  backend?: 'auto' | 'webgpu' | 'wasm'
}): Required<ModelConfig>`,
    example: `import { configure } from '@rosswaycaster/funcs'

const cfg = configure({
  modelBaseUrl: '/funcs',
  defaultTier: 'light',
  backend: 'auto'
})`,
    options: [
      ['modelBaseUrl', 'string | null', 'Same-origin or custom CDN prefix serving .base.func weights in browsers.'],
      ['modelDir', 'string | null', 'Local directory path for air-gapped Node >= 24 environments.'],
      ['cacheDir', 'string | null', 'Override Node disk cache path (defaults to ~/.cache/funcs/v0.1 or FUNCS_CACHE_DIR).'],
      ['mirrors', 'string[]', 'Ordered failover mirror URLs (default: Hugging Face Hub → GitHub Releases v0.1.0).'],
      ['backend', "'auto' | 'webgpu' | 'wasm'", 'Choose automatic WebGPU with WASM fallback or force a specific backend.']
    ],
    tryMode: 'sync',
    sampleInput: '{"defaultTier":"light","backend":"auto"}'
  },
  {
    id: 'preload',
    name: 'preload',
    category: 'Primary API',
    badge: 'Lazy AI',
    tagline: 'Pre-download, SHA-256 + CRC32 verify, and cache model tiers with progress and AbortSignal support.',
    signature: `preload(
  target?: 'light' | 'standard' | 'pro' | 'intent' | 'all',
  options?: { onProgress?: (event: ProgressEvent) => void; signal?: AbortSignal }
): Promise<Record<string, PreloadedModelAssets>>`,
    example: `import { preload } from '@rosswaycaster/funcs'

await preload('light', {
  onProgress: ({ percent, phase }) => console.log(phase, percent)
})`,
    options: [
      ['target', 'PreloadTarget', 'Model tier or bundle to warm ("light", "standard", "pro", "intent", or "all").'],
      ['onProgress', '(e: ProgressEvent) => void', 'Callback with loaded, total, percent, phase, and file.'],
      ['signal', 'AbortSignal', 'Optional AbortController signal to cancel downloads cleanly.']
    ],
    tryMode: 'none',
    sampleInput: null
  },
  {
    id: 'resolve',
    name: 'resolve',
    category: 'Core utilities',
    badge: 'Core · Sync',
    tagline: 'Resolve a natural-language reference ("the pro plan", "it") to a single item ID.',
    signature: `resolve(text: string, items: FuncItem[], selection?: FuncSelection): ResolveResult`,
    example: `import { resolve } from '@rosswaycaster/funcs/core'

const hit = resolve('the pro plan', ITEMS)
// { status: 'resolved', id: 'pro', ... }`,
    options: [
      ['text', 'string', 'User instruction or reference phrase.'],
      ['items', 'FuncItem[]', 'Candidate objects with id, name, and optional type.'],
      ['selection', 'FuncSelection', 'Optional active selection ID(s) for pronoun resolution ("it").']
    ],
    tryMode: 'sync',
    sampleInput: 'the pro plan'
  },
  {
    id: 'targets',
    name: 'targets',
    category: 'Core utilities',
    badge: 'Core · Sync',
    tagline: 'Resolve multi-target selectors and exclusions ("every plan except Basic").',
    signature: `targets(text: string, items: FuncItem[], selection?: FuncSelection): TargetsResult`,
    example: `import { targets } from '@rosswaycaster/funcs/core'

const res = targets('every plan except Basic', ITEMS)
// { status: 'resolved', ids: ['pro', 'team', 'enterprise'], excluded: ['basic'] }`,
    options: [
      ['text', 'string', 'Target phrase including quantifiers and "except / excluding" clauses.'],
      ['items', 'FuncItem[]', 'Candidate records to filter.'],
      ['selection', 'FuncSelection', 'Optional current selection ID(s).']
    ],
    tryMode: 'sync',
    sampleInput: 'every plan except Basic'
  },
  {
    id: 'quantities',
    name: 'quantities',
    category: 'Core utilities',
    badge: 'Core · Sync',
    tagline: 'Extract all money, duration, percent, and numeric quantities with UTF-16 spans.',
    signature: `quantities(text: string): QuantitiesResult`,
    example: `import { quantities } from '@rosswaycaster/funcs/core'

const q = quantities('Budget $250, timeout 2h30m, discount 15%')`,
    options: [
      ['text', 'string', 'Input text containing monetary, duration, percent, or scalar quantities.']
    ],
    tryMode: 'sync',
    sampleInput: 'Budget 250 USD, timeout 2h30m, discount 15%'
  },
  {
    id: 'normalizeQuantity',
    name: 'normalizeQuantity',
    category: 'Core utilities',
    badge: 'Core · Sync',
    tagline: 'Parse and normalize a single quantity of a specific kind (money, duration, percent, number).',
    signature: `normalizeQuantity(text: string, kind: 'money' | 'duration' | 'percent' | 'number'): NormalizeQuantityResult`,
    example: `import { normalizeQuantity } from '@rosswaycaster/funcs/core'

const dur = normalizeQuantity('2h30m', 'duration')
// { status: 'resolved', value: 9000, unit: 's' }`,
    options: [
      ['text', 'string', 'Single quantity string such as "2h30m" or "$250".'],
      ['kind', 'QuantityKind', 'Expected unit family: "money", "duration", "percent", or "number".']
    ],
    tryMode: 'sync',
    sampleInput: '2h30m'
  },
  {
    id: 'split',
    name: 'split',
    category: 'Core utilities',
    badge: 'Core · Sync',
    tagline: 'Split compound English instructions into clean top-level clauses.',
    signature: `split(text: string): string[]`,
    example: `import { split } from '@rosswaycaster/funcs/core'

split('move Pro up 24px, then hide Basic')`,
    options: [
      ['text', 'string', 'Compound sentence or multi-step command string.']
    ],
    tryMode: 'sync',
    sampleInput: 'move Pro up 24px, then hide Basic'
  },
  {
    id: 'splitClauses',
    name: 'splitClauses',
    category: 'Core utilities',
    badge: 'Core · Sync',
    tagline: 'Return a structured FuncResult envelope containing split instruction clauses.',
    signature: `splitClauses(text: string): SplitClausesResult`,
    example: `import { splitClauses } from '@rosswaycaster/funcs/core'

const res = splitClauses('rename header to Overview and lock sidebar')`,
    options: [
      ['text', 'string', 'Compound instruction string to segment into clauses.']
    ],
    tryMode: 'sync',
    sampleInput: 'rename header to Overview and lock sidebar'
  },
  {
    id: 'direction',
    name: 'direction',
    category: 'Core utilities',
    badge: 'Core · Sync',
    tagline: 'Extract spatial direction, distance/angle amount, and relative degree ("slightly left").',
    signature: `direction(text: string): DirectionResult`,
    example: `import { direction } from '@rosswaycaster/funcs/core'

const d = direction('nudge left by 16px')
// { status: 'resolved', direction: 'left', amount: { value: 16, unit: 'px' } }`,
    options: [
      ['text', 'string', 'Spatial or rotation phrase (supports polarity & negation guards).']
    ],
    tryMode: 'sync',
    sampleInput: 'nudge left by 16px'
  },
  {
    id: 'pipe',
    name: 'pipe',
    category: 'Core utilities',
    badge: 'Core · Sync',
    tagline: 'Compose synchronous FuncResult steps left-to-right, short-circuiting on non-resolved states.',
    signature: `pipe<T = FuncResult>(...steps: Array<(input: any) => any>): (initial: unknown) => T`,
    example: `import { extract } from '@rosswaycaster/funcs'
import { pipe, quantities, targets } from '@rosswaycaster/funcs/core'

const workflow = pipe(
  text => targets(text, ITEMS),
  res => ({ ...res, count: res.ids.length })
)
const out = workflow('every plan except Basic')`,
    options: [
      ['steps', 'StepFn[]', 'Synchronous functions returning FuncResult objects (e.g. extract, quantities, resolve, targets).']
    ],
    tryMode: 'sync',
    sampleInput: 'every plan except Basic'
  },
  {
    id: 'compose',
    name: 'compose',
    category: 'Core utilities',
    badge: 'Core · Sync',
    tagline: 'Compose synchronous FuncResult steps right-to-left with uncertainty propagation.',
    signature: `compose<T = FuncResult>(...steps: Array<(input: any) => any>): (initial: unknown) => T`,
    example: `import { extract } from '@rosswaycaster/funcs'
import { compose, quantities, resolve } from '@rosswaycaster/funcs/core'

const workflow = compose(
  res => ({ ...res, summary: res.id ?? res.fields }),
  text => resolve(text, ITEMS)
)
const out = workflow('the pro plan')`,
    options: [
      ['steps', 'StepFn[]', 'Synchronous functions executed right-to-left (e.g. extract, quantities, resolve, targets).']
    ],
    tryMode: 'sync',
    sampleInput: 'the pro plan'
  }
]

export const SPECS_DATA = {
  footprint: [
    ['npm install size', '< 140 KB packed · 0 runtime dependencies · MIT'],
    ['Extract base models', 'light 8.3 MB · standard 15.3 MB · pro 32.1 MB (gz, MIT)'],
    ['Intent base model', 'intent.base.func 15.8 MB (gz, Apache-2.0)'],
    ['Compiled cartridges', '48–101 KB raw (46–94 KB gz) per domain · < 1 ms hot-swap'],
    ['User learning memory', '4–16 KB fixed size .mem.func · ~19 µs .learn() update'],
    ['Warm latency', '< 1 ms sync · 12–20 ms WebGPU · 11–70 ms WASM SIMD128'],
    ['Weight preservation', '2-mirror delivery: Hugging Face Hub (Browser + Node CDN) · GitHub Releases v0.1.0 (Node / CLI failover)'],
    ['Supported runtimes', 'Chrome / Safari / Firefox (WebGPU + WASM) & Node >= 24']
  ],
  goodFit: [
    'Form autofill, email/invoice parsing, and support ticket triage with known schemas and exact UTF-16 spans.',
    '⌘K command palettes that handle paraphrases, retractions, disabled actions, and live .learn() customization.',
    'Deterministic entity resolution, quantity normalization, and clause splitting via @rosswaycaster/funcs/core.',
    'Offline-first, privacy-sensitive, or high-frequency client workflows where API round-trips hurt UX.'
  ],
  escalateToLlm: [
    'Open-ended prose generation, multi-paragraph summarization, or conversational chat.',
    'Cross-document reasoning or rare, deeply nested zero-shot schemas.',
    'Pass escalateBelow: 0.75 to handle confident cases locally in milliseconds and route only low-confidence edge cases to your cloud LLM.'
  ]
}
