// Verified product fixtures, playground presets, and API reference for funcs.com.
// Zero external network URLs; zero internal research jargon; single unified funcs.com brand.

export const SYNC_EXTRACT_SCHEMA = {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD', required: true },
  timeout: { type: 'duration', unit: 's' },
  dueDate: { type: 'date', required: true },
  priority: { type: 'enum', values: ['low', 'medium', 'high'] }
}

export const SYNC_EXTRACT_PRESETS = [
  {
    label: 'Handoff note',
    text: 'Contact nadia@northstar.io, budget 250 USD, timeout 2h30m, due 2027-07-12, priority high.'
  },
  {
    label: 'Slack request',
    text: 'Send details to dev@acme.io — cap spend at 1,200 USD, SLA 45 minutes, ship by 2026-08-15, priority medium.'
  },
  {
    label: 'Unclear budget',
    text: 'Not 50 USD and not high priority, maybe somewhere around 100 USD to 200 USD later.'
  }
]

// Each demo schema matches its corresponding extraction cartridges.
export const CARTRIDGE_DOMAINS = [
  {
    id: 'booking',
    label: 'Shipping & Bookings',
    file: 'light-booking.func',
    url: '/cartridges/light-booking.func',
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
        label: 'Corrected date',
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
    file: 'light-invoice.func',
    url: '/cartridges/light-invoice.func',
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
        label: 'Itemized receipt',
        text: 'Receipt #RCP-8812 from Harbor Café Supply (USD), paid in full: 3 x Espresso Filter Packs @ $18.00 = $54.00; 2 x Oat Milk Cases @ $24.00 = $48.00. Subtotal $102.00, tax $8.16, total $110.16. Notes: Deliver to kitchen counter.'
      },
      {
        label: 'Net 30 invoice',
        text: 'Invoice INV-2026-104 from Northstar Paper Co. Currency: USD. Subtotal $400.00, tax $32.00, total $432.00. Due 2026-05-15 under Net 30 terms. Status: unpaid.'
      },
      {
        label: 'Excluded tax',
        text: 'Bill #INV-3341 from Kestrel Security: subtotal $600.00, no tax applies (do not add $48.00 tax), total $600.00, Due on receipt, not yet paid.'
      },
      {
        label: 'Short invoice',
        text: 'Invoice F137 from Copper Mill was settled yesterday. Total USD 209.41.'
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
    file: 'light-support.func',
    url: '/cartridges/light-support.func',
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
        label: 'Service outage',
        text: 'Case #SUP-912 reported by Marcus Vance (pro): high severity in API Gateway. Affected systems: auth-proxy in us-east-1 (ERR_502) and token-issuer in eu-west-1 (ERR_504). Workaround exists by retrying; do not escalate. Summary: intermittent gateway timeouts during peak sync.'
      },
      {
        label: 'Critical incident',
        text: 'Ticket INC-4410 from Elena Rostova (enterprise tier): severity critical in Billing Webhooks. No workaround available; escalation needed immediately.'
      },
      {
        label: 'Unicode ticket',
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
  { id: 'duplicate_selection', label: 'Duplicate Selection', description: 'Clone the selected frame or layer', disabled: false },
  { id: 'group_layers', label: 'Group Layers', description: 'Combine selected layers into a group', disabled: false },
  { id: 'ungroup_selection', label: 'Ungroup Selection', description: 'Dissolve a grouped folder into separate layers', disabled: false },
  { id: 'align_left', label: 'Align Left', description: 'Snap selected objects to their left edge', disabled: false },
  { id: 'distribute_horizontally', label: 'Distribute Horizontally', description: 'Space three or more objects evenly', disabled: false },
  { id: 'bring_to_front', label: 'Bring to Front', description: 'Move selected element to the top', disabled: false },
  { id: 'send_to_back', label: 'Send to Back', description: 'Push selected element to the bottom', disabled: false },
  { id: 'export_png', label: 'Export as PNG', description: 'Download the selected frame as PNG', disabled: false },
  { id: 'export_svg', label: 'Export as SVG', description: 'Download the selected graphic as SVG', disabled: false },
  { id: 'flatten_image', label: 'Flatten Image', description: 'Merge all visible layers into one bitmap', disabled: true },
  { id: 'flip_horizontal', label: 'Flip Horizontal', description: 'Mirror the selected artwork left-to-right', disabled: false },
  { id: 'rotate_90_cw', label: 'Rotate 90° Clockwise', description: 'Turn the selected layer 90 degrees clockwise', disabled: false },
  { id: 'lock_layer', label: 'Lock Layer', description: 'Freeze the selected layer against edits', disabled: false },
  { id: 'delete_selection', label: 'Delete Selection', description: 'Remove selected elements from the canvas', disabled: false }
]

export const INTENT_PRESETS = [
  { label: 'Match a command', q: 'Make an exact copy of the selected card frame' },
  { label: 'Disabled command', q: 'Flatten all visible layers down into one bitmap image' },
  { label: 'Change of mind', q: 'Turn the badge 90 degrees clockwise, wait no, mirror it left to right instead' },
  { label: 'Ambiguous request', q: 'Export the selected artboard as an image file' },
  { label: 'Negation', q: "Never delete the selected layer, don't touch anything" }
]

// Sample fixture for @rosswaycaster/funcs/core resolve, targets, pipe, and compose sandboxes
export const ITEMS = [
  { id: 'basic', name: 'Basic', tier: 'Starter', type: 'plan', price: 10 },
  { id: 'pro', name: 'Pro', tier: 'Growth', type: 'plan', price: 40 },
  { id: 'team', name: 'Team', tier: 'Scale', type: 'plan', price: 80 },
  { id: 'enterprise', name: 'Enterprise', tier: 'Custom', type: 'plan', price: 200 }
]

// Generate examples from the same inputs, schema and commands as the demo.
export function extractCall(schema) {
  const fields = Object.entries(schema).map(([name, options]) => {
    const props = Object.entries(options).map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    return `  ${name}: { ${props.join(', ')} }`
  })
  return `const result = extract(text, {
${fields.join(',\n')}
})`
}

export function extractExample(text, schema) {
  return `import { extract } from '@rosswaycaster/funcs'

const text = ${JSON.stringify(text)}
${extractCall(schema)}

console.log(result.status, result.fields, result.spans)`
}

export function intentCall(threshold, { cartridge, learn, disabled } = {}) {
  const options = disabled ? `, { disabled: [${disabled.join(', ')}] }` : ''
  const config = [
    cartridge && `cartridge: '${cartridge}'`,
    threshold && `escalateBelow: ${threshold}`
  ].filter(Boolean).join(',\n  ')
  const learnLine = learn ? `
// Optional: teach a phrase before routing
// await palette.learn(${JSON.stringify(learn.phrase)}, '${learn.target}')
` : ''
  return `const palette = await intent.create(commands, {
  ${config}
})
${learnLine}
const match = await palette.run(query${options})`
}

export function intentExample(query, threshold, options = {}) {
  const commands = (options.commands ?? PALETTE_COMMANDS).map(({ id, label, disabled }) =>
    `    { id: '${id}', label: ${JSON.stringify(label)}${disabled ? ', disabled: true' : ''} }`)
  return `import { intent } from '@rosswaycaster/funcs'

const query = ${JSON.stringify(query)}
const commands = getCommands()
${options.cartridge ? `// Serve editor.func at ${options.cartridge}\n` : ''}${intentCall(threshold, options)}
console.log(match.status, match.value, match.confidence)
palette.dispose()

function getCommands() {
  return [
${commands.join(',\n')}
  ]
}`
}


export const SETUP_SNIPPETS = {
  extract: `import { extract } from '@rosswaycaster/funcs'

const note = 'Email pat@example.com. Budget: $250.'
const result = extract(note, {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD' }
})

console.log(result.fields)
// { contact: 'pat@example.com', budget: 250 }`,

  intent: `import { intent } from '@rosswaycaster/funcs'

const commands = [
  'Duplicate Selection',
  'Group Layers',
  'Delete Selection'
]

const match = await intent('Group these layers', commands)
console.log(match.status, match.value)`,

  fallback: `import { intent } from '@rosswaycaster/funcs'

const commands = ['Duplicate Selection', 'Group Layers',
  'Delete Selection']

// Pass your own server handler to allow remote suggestions.
export async function suggest(text, askLLM) {
  const match = await intent(text, commands, {
    escalateBelow: 0.75
  })
  if (match.route === 'escalate' && askLLM) {
    return askLLM(text, commands)
  }
  return match
}`,

  memory: `import { intent } from '@rosswaycaster/funcs'

const palette = await intent.create([
  'Duplicate Selection', 'Delete Selection'
])

await palette.learn('one more like this', 'Duplicate Selection')
const match = await palette.run('one more like this')
console.log(match.value)
const memory = palette.exportMemory()
palette.dispose()`,

  selfHost: `# Download and verify the models for your site
npx @rosswaycaster/funcs pull light intent --out ./public/funcs --cartridges
npx @rosswaycaster/funcs verify ./public/funcs

# Inspect a task cartridge
npx @rosswaycaster/funcs inspect ./public/funcs/booking.func`
}

export const CLI_SNIPPETS = {
  pullAndVerify: SETUP_SNIPPETS.selfHost,
  train: `npm install @rosswaycaster/funcs
npx funcs train init hikes.json
npx funcs train hikes.json --tier all`,
  task: `{
  "schema": { "trail": "string" },
  "examples": [
    { "input": "Hiked Oak Ridge.",
      "output": { "trail": "Oak Ridge" } },
    { "input": "Finished Cedar Loop.",
      "output": { "trail": "Cedar Loop" } },
    { "input": "Blue Lake was muddy.",
      "output": { "trail": "Blue Lake" } },
    { "input": "No hike today.", "output": {} }
  ],
  "test": [
    { "input": "Hiked Silver Creek.",
      "output": { "trail": "Silver Creek" } }
  ]
}`,
  use: `import { extract } from '@rosswaycaster/funcs'
import { schema, options } from './hikes.trained/task.mjs'

const model = await extract.create(schema, options('standard'))
try {
  const result = await model.run('Hiked 5 miles on Willow Pass.')
  console.log(result.fields)
} finally {
  model.dispose()
}`,
  configureAndPreload: `import { configure, preload } from '@rosswaycaster/funcs'

configure({ modelBaseUrl: '/funcs' })

await preload('light', {
  onProgress: ({ phase, percent }) => {
    console.log(phase, percent)
  }
})`
}

// API Reference: 4 primary exports from '@rosswaycaster/funcs' + 9 secondary helpers from '@rosswaycaster/funcs/core' (13 total)
export const API_DOCS = [
  {
    id: 'extract',
    name: 'extract',
    category: 'Primary API',
    badge: 'Sync + async',
    tagline: 'Read dates, amounts and email addresses in plain JavaScript. Use a model when the meaning of a field depends on the surrounding words.',
    signature: `extract(text: string, schema: ExtractSchema, options?: ExtractOptions): ExtractResult
extract.async(text: string, schema: ExtractSchema, options?: ExtractAsyncOptions): Promise<ExtractResult>
extract.create(schema: ExtractSchema, options?: ExtractAsyncOptions): Promise<ExtractorInstance>`,
    example: `import { extract } from '@rosswaycaster/funcs'

const text = 'Contact nadia@northstar.io, budget $250, due 2026-07-12'
const result = extract(text, {
  contact: { type: 'email' },
  budget: { type: 'money', unit: 'USD' },
  dueDate: { type: 'date' }
})

console.log(result.fields)`,
    options: [
      ['text', 'string', 'Source text. Use text.slice(start, end) to recover a span from its UTF-16 offsets.'],
      ['schema', 'ExtractSchema', 'Use email, url, date, money, duration, percent, number, enum or string. Strings need a field label or a pattern. Model calls also support boolean, object and array.'],
      ['options', 'ExtractOptions | ExtractAsyncOptions', 'Use extract() for synchronous parsing, extract.async() for one model call or extract.create() for repeated calls to run(). Call dispose() when finished. The options below apply to model calls.'],
      ['tier', "'light' | 'standard' | 'pro'", 'Choose the extraction model size.'],
      ['cartridge', 'BinarySource', 'Task cartridge as a URL, file path, Uint8Array or ArrayBuffer.'],
      ['memory', 'BinarySource', 'Use extract.create() to restore corrections from a .mem.func file.'],
      ['recoverMissing', 'boolean', 'Classic automatically checks the text for missing fields with or without a cartridge. Set false to skip this step. It requires the default confidence and presence thresholds, the presence gate and no learned corrections.'],
      ['escalateBelow', 'number', 'Flag low-confidence results for your app to handle.'],
      ['backend', "'auto' | 'webgpu' | 'wasm'", 'Cartridges use WebAssembly. For extraction without a cartridge, auto can select WebGPU.']
    ],
    tryMode: 'sync',
    sampleInput: 'Contact nadia@northstar.io, budget $250, due 2026-07-12'
  },
  {
    id: 'intent',
    name: 'intent',
    category: 'Primary API',
    badge: 'Async',
    tagline: 'Match a request to a command. Only act when match.status is "resolved".',
    signature: `intent(text: string, commands: CommandInput[], config?: IntentOptions): Promise<IntentResult>
intent.create(commands: CommandInput[], config?: IntentOptions): Promise<IntentPaletteInstance>`,
    example: `import { intent } from '@rosswaycaster/funcs'

const commands = [
  { id: 'duplicate', label: 'Duplicate Selection' },
  { id: 'flatten', label: 'Flatten Image', disabled: true },
  { id: 'delete', label: 'Delete Selection' }
]

const match = await intent('Duplicate this layer', commands)
console.log(match.status, match.id)`,
    options: [
      ['text', 'string', 'The request to match against your commands.'],
      ['commands', 'CommandInput[]', 'One to 32 distinct strings or objects with a label and optional id, disabled and description properties.'],
      ['config', 'IntentOptions', 'Pass the options below to intent() or build a reusable palette with intent.create(). Call palette.run(text) to match a command or palette.learn(text, id) to teach a phrase. Call palette.dispose() when finished.'],
      ['cartridge', 'BinarySource', 'Optional task cartridge such as editor.func.'],
      ['memory', 'BinarySource', 'Optional .mem.func file restoring learned phrases.'],
      ['disabled', 'number[]', 'Zero-based indices of commands currently disabled in UI state.'],
      ['escalateBelow', 'number', 'Flag low-confidence matches for review. Unknown and disabled commands can still return "unknown" or "unavailable".']
    ],
    tryMode: 'lazy',
    sampleInput: 'Duplicate this layer'
  },
  {
    id: 'configure',
    name: 'configure',
    category: 'Primary API',
    badge: 'Sync',
    tagline: 'Set model locations, caching and compute defaults before your first model call.',
    signature: `configure(options?: ModelConfig): Required<ModelConfig>`,
    example: `import { configure } from '@rosswaycaster/funcs'

const cfg = configure({
  defaultTier: 'light',
  backend: 'auto'
})`,
    options: [
      ['modelBaseUrl', 'string | null', 'Same-origin or custom CDN prefix serving .base.func weights in browsers.'],
      ['modelDir', 'string | null', 'Local directory path for air-gapped Node >= 24 environments.'],
      ['cacheDir', 'string | null', 'Override Node disk cache path (defaults to ~/.cache/funcs/v0.1 or FUNCS_CACHE_DIR).'],
      ['mirrors', 'string[]', 'Browsers use Hugging Face by default. Node.js can fall back to GitHub Releases.'],
      ['defaultTier', "'light' | 'standard' | 'pro'", 'Default model for asynchronous extraction.'],
      ['backend', "'auto' | 'webgpu' | 'wasm'", 'Choose automatic WebGPU with WASM fallback or force a specific backend.']
    ],
    tryMode: 'sync',
    sampleInput: '{"defaultTier":"light","backend":"auto"}'
  },
  {
    id: 'preload',
    name: 'preload',
    category: 'Primary API',
    badge: 'Async',
    tagline: 'Download, verify and cache models before the first request.',
    signature: `preload(
  target?: PreloadTarget,
  options?: PreloadOptions
): Promise<Record<string, PreloadedModelAssets>>`,
    example: `import { preload } from '@rosswaycaster/funcs'

await preload('light', {
  onProgress: ({ percent, phase }) => console.log(phase, percent)
})`,
    options: [
      ['target', 'PreloadTarget', 'Choose light, standard, pro, intent or all.'],
      ['onProgress', '(e: ProgressEvent) => void', 'Receive the loaded bytes, total, percent, phase and optional filename.'],
      ['signal', 'AbortSignal', 'Optional AbortController signal to cancel downloads cleanly.']
    ],
    tryMode: 'none',
    sampleInput: null
  },
  {
    id: 'resolve',
    name: 'resolve',
    category: 'Core utilities',
    badge: 'Sync',
    tagline: 'Find the ID of one item by name or by a reference to the current selection.',
    signature: `resolve(text: string, items: FuncItem[], selection?: FuncSelection): ResolveResult`,
    example: `import { resolve } from '@rosswaycaster/funcs/core'

const plans = [
  { id: 'basic', name: 'Basic', type: 'plan' },
  { id: 'pro', name: 'Pro', type: 'plan' },
  { id: 'team', name: 'Team', type: 'plan' },
  { id: 'enterprise', name: 'Enterprise', type: 'plan' }
]

const hit = resolve('the pro plan', plans)
console.log(hit.id) // 'pro'`,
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
    badge: 'Sync',
    tagline: 'Select multiple items by name or type, with support for exclusions.',
    signature: `targets(text: string, items: FuncItem[], selection?: FuncSelection): TargetsResult`,
    example: `import { targets } from '@rosswaycaster/funcs/core'

const plans = [
  { id: 'basic', name: 'Basic', type: 'plan' },
  { id: 'pro', name: 'Pro', type: 'plan' },
  { id: 'team', name: 'Team', type: 'plan' },
  { id: 'enterprise', name: 'Enterprise', type: 'plan' }
]

const result = targets('every plan except Basic', plans)
console.log(result.ids) // ['pro', 'team', 'enterprise']`,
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
    badge: 'Sync',
    tagline: 'Find amounts, durations, percentages and numbers with their original text and offsets.',
    signature: `quantities(text: string): QuantitiesResult`,
    example: `import { quantities } from '@rosswaycaster/funcs/core'

const result = quantities('Budget 250 USD, timeout 2h30m, discount 15%')
console.log(result.items)`,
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
    badge: 'Sync',
    tagline: 'Convert a single amount, duration, percentage or number to a standard value and unit.',
    signature: `normalizeQuantity(text: string, kind: QuantityKind): NormalizeQuantityResult`,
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
    badge: 'Sync',
    tagline: 'Split a multi-step instruction into an array of strings.',
    signature: `split(text: string): string[]`,
    example: `import { split } from '@rosswaycaster/funcs/core'

const steps = split('move Pro up 24px, then hide Basic')
// ['move Pro up 24px', 'hide Basic']`,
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
    badge: 'Sync',
    tagline: 'Split an instruction into clauses and return them with a status and any issues.',
    signature: `splitClauses(text: string): SplitClausesResult`,
    example: `import { splitClauses } from '@rosswaycaster/funcs/core'

const result = splitClauses('rename header to Overview and lock sidebar')
console.log(result.status, result.clauses)`,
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
    badge: 'Sync',
    tagline: 'Read a direction and its distance, angle or relative degree from a command.',
    signature: `direction(text: string): DirectionResult`,
    example: `import { direction } from '@rosswaycaster/funcs/core'

const d = direction('nudge left by 16px')
console.log(d.direction, d.amount) // 'left', { value: 16, unit: 'px' }`,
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
    badge: 'Sync',
    tagline: 'Run functions from left to right. Stop on unknown, unavailable or escalate and carry partial results forward.',
    signature: `pipe<T = FuncResult>(...steps: Array<StepFn<any, any>>): (initial: unknown) => T`,
    example: `import { pipe, splitClauses } from '@rosswaycaster/funcs/core'

const countSteps = pipe(
  splitClauses,
  result => ({ ...result, count: result.clauses.length })
)

console.log(countSteps('hide Basic and move Pro').count)`,
    options: [
      ['steps', 'StepFn[]', 'Synchronous functions in execution order. Each receives the previous result.']
    ],
    tryMode: 'sync',
    sampleInput: 'hide Basic and move Pro'
  },
  {
    id: 'compose',
    name: 'compose',
    category: 'Core utilities',
    badge: 'Sync',
    tagline: 'Run functions from right to left. Stop on unknown, unavailable or escalate and carry partial results forward.',
    signature: `compose<T = FuncResult>(...steps: Array<StepFn<any, any>>): (initial: unknown) => T`,
    example: `import { compose, splitClauses } from '@rosswaycaster/funcs/core'

const firstStep = compose(
  result => ({ ...result, first: result.clauses[0] }),
  splitClauses
)

console.log(firstStep('hide Basic and move Pro').first)`,
    options: [
      ['steps', 'StepFn[]', 'Synchronous functions in reverse execution order. The last one receives the input.']
    ],
    tryMode: 'sync',
    sampleInput: 'hide Basic and move Pro'
  }
]

export const SPECS_DATA = {
  footprint: [
    ['npm package', 'Under 140 KB packed · No runtime dependencies · MIT'],
    ['Runtimes', 'Chrome, Safari and Firefox with WebGPU or WebAssembly · Node.js 24 and later'],
    ['Extraction models', 'Light 9.4 MB · Standard 17.5 MB · Pro 36.9 MB · Shared vocabulary 1.9 MB · MIT'],
    ['Intent model', '17.7 MB · Vocabulary 232 KB · Apache-2.0'],
    ['Cartridges', 'Demo files range from 48 to 179 KB uncompressed, depending on the task and model'],
    ['User memory', 'About 4–17 KB per file, depending on encoding'],
    ['Latency', 'Depends on the device, model, text and schema. See the homepage for measured examples.']
  ],
  goodFit: [
    'Fill a form from an email or extract line items from an invoice.',
    'Route a request to one of your app’s commands.',
    'Match records, normalize quantities or split instructions without downloading a model.'
  ],
  escalateToLlm: [
    'The task requires original text, a summary or a conversation.',
    'The answer depends on reasoning across documents or a complex, unfamiliar schema.'
  ]
}
