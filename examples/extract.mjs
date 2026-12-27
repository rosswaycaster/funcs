import { CARTRIDGE_DOMAINS } from '../site/data/demos.mjs'
import { extract } from '@rosswaycaster/funcs'

const syncNote = 'Contact nadia@northstar.io, budget 250 USD, due 2026-07-12'
const quick = extract(syncNote, {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD', required: true },
  dueDate: { type: 'date', required: true }
})
console.log('Sync Tier 0:', quick.status, quick.fields)

const bookingSchema = CARTRIDGE_DOMAINS.find(d => d.id === 'booking').schema
const extractor = await extract.create(bookingSchema, {
  tier: 'light',
  cartridge: new URL('../cartridges/light-booking.func', import.meta.url),
  escalateBelow: 0.75
})
const res = await extractor.run('Order #ORD-5501 for Nadia Chen: reroute shipment. Leave at dock B.')
console.log('Cartridge:', res.status, res.fields)
extractor.dispose()
