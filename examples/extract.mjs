import { extract } from 'funcs'

const syncNote = 'Contact nadia@northstar.io, budget 250 USD, due 2026-07-12'
const quick = extract(syncNote, {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD', required: true },
  dueDate: { type: 'date', required: true }
})
console.log('Sync Tier 0:', quick.status, quick.fields)

const bookingSchema = {
  orderId: { type: 'string', required: true },
  customer: { type: 'string', required: true },
  actionType: { type: 'enum', values: ['create', 'update', 'reroute', 'cancel'], required: true },
  specialInstructions: { type: 'string', nullable: true }
}
const extractor = await extract.create(bookingSchema, {
  tier: 'light',
  cartridge: new URL('../cartridges/booking.func', import.meta.url),
  escalateBelow: 0.75
})
const res = await extractor.run('Order #ORD-5501 for Nadia Chen: reroute shipment. Leave at dock B.')
console.log('Cartridge:', res.status, res.fields)
extractor.dispose()
