import { performance } from 'node:perf_hooks'
import { extract } from 'funcs'

const sharedSchema = {
  recordId: { type: 'string', description: 'order, invoice, or ticket identifier', required: true },
  party: { type: 'string', description: 'customer or vendor name', required: true },
  notes: { type: 'string', description: 'delivery notes, terms, or incident summary', nullable: true }
}
const extractor = await extract.create(sharedSchema, {
  tier: 'light',
  cartridge: new URL('../cartridges/booking.func', import.meta.url)
})
const jobs = [
  ['booking.func', 'Order #ORD-5501 for Nadia Chen: leave at dock B.'],
  ['invoice.func', 'Invoice #INV-2026-104 from Northstar Paper Co. Net 30 terms.'],
  ['support.func', 'Case #SUP-912 reported by Marcus Vance: intermittent gateway timeouts.']
]
for (const [file, text] of jobs) {
  const t0 = performance.now()
  await extractor.swapCartridge(new URL(`../cartridges/${file}`, import.meta.url))
  const swapMs = (performance.now() - t0).toFixed(2)
  const out = await extractor.run(text)
  console.log(`${file} swap=${swapMs}ms ->`, out.status, out.fields)
}
extractor.dispose()
