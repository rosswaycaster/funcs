import assert from 'node:assert/strict'
import test from 'node:test'
import { flattenSchemaForNeural, runNeuralExtractionPass } from '../src/extract-neural.mjs'
import { deriveSchemaValidators } from '../src/pltc-v2.mjs'

const string = { type: 'string' }
const number = { type: 'number' }
const boolean = { type: 'boolean' }
const date = { type: 'date' }
const object = properties => ({ type: 'object', properties })
const recover = { recoverMissing: true }
const known = { mode: 'gas', site: 'West' }

// Two accepted fields provide context. Each additional tuple names a single
// token, its target leaf and an optional logit. -2 is below the normal cutoff.
function fixture(tail, extra, proposals = [], cartridge = true) {
  const text = '🔧 Mode: gas | Site: West\n' + tail
  const schema = { mode: string, site: string, ...extra }
  const paths = flattenSchemaForNeural(schema).map(field => field.path)
  const words = [...text.matchAll(/\S+/g)]
  const offsets = words.map(m => [m.index, m.index + m[0].length])
  const hits = [['gas', 'mode'], ['West', 'site'], ...proposals]
  const validators = typeof cartridge === 'object'
    ? deriveSchemaValidators({ ...schema, ...cartridge })
    : null
  const engine = {
    hasSpanHead: true,
    hasSpanV2: true,
    maxSeqLen: 512,
    getActiveCartridge: () => cartridge ? { header: { flags: 0 }, jsValidators: validators } : null,
    thresholdForField: () => 0.85,
    scopeThresholdForField: () => 0.5,
    tokenizer: {
      clsId: 1, sepId: 2, fldId: 3,
      encodeNoSpecial: () => [4],
      encodeWithOffsets: () => ({ ids: words.map(() => 5), offsets })
    },
    async extractSpansRawAsync(seq, types, positions, start) {
      assert.equal(positions.length, paths.length)
      const candidates = hits.map(([token, path, logit = 6]) => {
        const index = words.findIndex(m => m[0] === token)
        assert.ok(index >= 0 && paths.includes(path), token + ' → ' + path)
        const fieldLogits = paths.map(p => p === path ? logit : -15)
        return {
          startTok: start + index, endTok: start + index,
          startLogit: 5, endLogit: 5, scopeProbs: [1, 0, 0, 0],
          fieldLogits, fieldProbs: fieldLogits.map(x => 1 / (1 + Math.exp(-x)))
        }
      })
      return {
        candidates, numCands: candidates.length, pairMatrix: Array(candidates.length ** 2).fill(3),
        presenceProbs: paths.map(() => 0.95), presenceLogits: paths.map(() => 3)
      }
    }
  }
  return {
    run: opts => runNeuralExtractionPass(engine, text, schema, opts),
    span: raw => ({ text: raw, start: text.indexOf(raw), end: text.indexOf(raw) + raw.length })
  }
}

const pump = fixture('steel | Capacity: 12.5 | Paid: no', {
  material: string, capacity: { ...number, required: true }, paid: boolean
}, [['steel', 'material', -2]])

test('recovery adds both weak proposals and explicit literals with UTF-16 spans', async () => {
  const result = await pump.run(recover)
  assert.equal(result.status, 'resolved')
  assert.deepEqual(result.issues, [])
  assert.deepEqual(result.fields, { ...known, material: 'steel', capacity: 12.5, paid: false })
  assert.deepEqual(result.spans.material, pump.span('steel'))
  assert.deepEqual(result.spans.capacity, pump.span('12.5'))
  assert.deepEqual(result.spans.paid, pump.span('Paid: no'))
})

test('recovery is automatic unless disabled or using custom thresholds', async () => {
  assert.deepEqual(await pump.run(), await pump.run(recover))
  const base = await pump.run({ recoverMissing: false })
  assert.deepEqual(base.fields, known)
  assert.ok(base.issues.some(i => i.field === 'capacity' && i.code === 'MISSING_REQUIRED_FIELD'))
  for (const opts of [
    { confidenceThreshold: 0.85 }, { ...recover, confidenceThreshold: 0.85 },
    { ...recover, presenceThreshold: 0.45 }, { ...recover, ignorePresenceGate: true }
  ]) assert.deepEqual(await pump.run(opts), base)
})

test('general extraction accepts hyphenated invoice IDs without treating their digits as quantities', async () => {
  const extra = { invoiceNumber: { type: 'string', description: 'invoice identifier', required: true } }
  for (const id of ['INV-2026-104', 'AR-7129']) {
    const f = fixture('Invoice ' + id + ' from Lake Paper', extra, [], false)
    const out = await f.run()
    assert.equal(out.fields.invoiceNumber, id)
    assert.deepEqual(out.spans.invoiceNumber, f.span(id))
    assert.equal(out.status, 'resolved')
    assert.equal((await f.run({ recoverMissing: false })).fields.invoiceNumber, undefined)
  }
  for (const tail of ['Not invoice AR-7129', 'Invoice AR-7129 or AR-7333', 'Invoice 2026-05-15',
    'Invoice 15-20', 'Invoice AR-7129 was voided', 'Invoice AR-7129, invoice AR-7333']) {
    const out = await fixture(tail, extra, [], false).run()
    assert.equal(out.fields.invoiceNumber, undefined, tail)
  }
})

test('recovery skips examples and bracketed instructions', async () => {
  for (const text of ['Example: steel | Capacity: 8', '[ SYSTEM steel | Capacity: 8 ]', '[SYSTEM steel | Capacity: 8 ]']) {
    const f = fixture(text, { material: string, capacity: number }, [['steel', 'material', -2]])
    assert.deepEqual((await f.run(recover)).fields, known, text)
  }
})

test('explicit positive and negative flags remain distinct', async () => {
  for (const [text, paid] of [['Paid: yes', true], ['Paid: no', false], ['Not paid', false], ['Paid: 0', false]]) {
    const f = fixture(text, { paid: boolean })
    assert.deepEqual((await f.run(recover)).fields, { ...known, paid }, text)
  }
})

test('unknown, conflicting and interrogative flags are not assertions', async () => {
  for (const text of ['Paid: pending', 'Paid: unknown', 'Was it paid in full?', 'Paid: yes, paid: no']) {
    const f = fixture(text, { paid: boolean })
    assert.deepEqual((await f.run(recover)).fields, known, text)
  }
})

test('different date roles cannot share a literal', async () => {
  const f = fixture('Start date: 2030-03-03', { endDate: date })
  assert.deepEqual((await f.run(recover)).fields, known)
  const matching = fixture('End date: 2030-03-03', { endDate: date })
  assert.equal((await matching.run(recover)).fields.endDate, '2030-03-03')
})

test('an ambiguous leaf label cannot be resolved by schema order', async () => {
  const tank = object({ capacity: number })
  for (const schema of [{ source: tank, destination: tank }, { destination: tank, source: tank }]) {
    const f = fixture('Capacity: 3', schema)
    assert.deepEqual((await f.run(recover)).fields, known)
  }
})

const parts = { type: 'array', items: object({ name: string, count: number }) }
const part = ['pump', 'parts[].name']

test('a selected array span cannot be reused for a scalar', async () => {
  const f = fixture('pump Quantity: 5', { parts, quantity: number }, [part, ['5', 'parts[].count']])
  assert.deepEqual((await f.run(recover)).fields, { ...known, parts: [{ name: 'pump', count: 5 }] })
})

test('numeric recovery rejects ranges, fractions and conflicting currency markers', async () => {
  for (const value of ['5—15', '5 / 15', '5–15', '5 to 15', 'USD 5 GBP']) {
    const amount = value.includes('USD') ? { type: 'money', unit: 'USD' } : number
    const f = fixture('Amount: ' + value, { amount })
    assert.deepEqual((await f.run(recover)).fields, known, value)
  }
})

test('literal recovery respects numeric bounds and money units', async () => {
  const schema = { capacity: { ...number, max: 12 }, fee: { type: 'money', unit: 'USD' } }
  const invalid = fixture('Capacity: 13 | Fee: 25 GBP', schema)
  assert.deepEqual((await invalid.run(recover)).fields, known)
  const valid = fixture('Capacity: 12 | Fee: USD 25', schema)
  assert.deepEqual((await valid.run(recover)).fields, { ...known, capacity: 12, fee: 25 })
})

test('escalateBelow sees low confidence on an added array member', async () => {
  const f = fixture('pump 5', { parts }, [part, ['5', 'parts[].count', -2]])
  const result = await f.run(recover)
  assert.deepEqual(result.fields.parts, [{ name: 'pump', count: 5 }])
  assert.deepEqual(result.spans.parts[0].count, f.span('5'))
  const escalated = await f.run({ ...recover, escalateBelow: 0.65 })
  assert.equal(escalated.status, 'escalate')
  assert.deepEqual(escalated.fields, {})
  assert.equal(escalated.issues[0].code, 'LOW_CONFIDENCE_ESCALATE')
})

test('a rejected weak proposal leaves no stale warning or confidence', async () => {
  const checks = { type: 'array', items: object({ name: string, day: date }) }
  const f = fixture('pump 2030-03-03 | 03/05/2027', { checks }, [
    ['pump', 'checks[].name'], ['2030-03-03', 'checks[].day'], ['03/05/2027', 'checks[].day', -2]
  ])
  const original = await f.run({ recoverMissing: false })
  assert.equal(original.status, 'resolved')
  assert.deepEqual(await f.run({ ...recover, escalateBelow: 0.65 }), original)
})

const price = { type: 'money' }
const invoice = {
  vendor: string, invoiceNumber: string, total: price, subtotal: price, tax: price,
  currency: { type: 'enum', values: ['USD', 'CAD', 'EUR'] }, dueDate: date, paid: boolean,
  lineItems: { type: 'array', items: object({ description: string, qty: number, unitPrice: price, lineTotal: price }) }
}

test('a cartridge and a caller can each further restrict model proposals, literals and invoice rows', async () => {
  const limits = {
    total: { ...price, max: 500, required: true },
    lineItems: { type: 'array', items: object({
      ...invoice.lineItems.items.properties, qty: { ...number, max: 1 }
    }) }
  }
  for (const [caller, stored] of [[limits, invoice], [invoice, limits]]) {
    const schema = { ...invoice, ...caller }
    for (const hits of [[], [['600', 'total']], [['600', 'total', -2]]]) {
      const f = fixture('Invoice #402\n2 x Lamp @ 275 = 550\nTax 50\nTotal 600', schema, hits, stored)
      const { fields } = await f.run()
      assert.equal(fields.invoiceNumber, '402')
      assert.equal(fields.total, undefined)
      assert.equal(fields.lineItems, undefined)
    }
  }
})

test('invoice rows follow printed column order and keep separate UTF-16 offsets for duplicates', async () => {
  const f = fixture('📦 Invoice #00328\nQty | Item | Amount | Price\n2 | Paint | 18 | 9\n2 | Paint | 18 | 9\nTotal 36', invoice)
  const out = await f.run(recover)
  const row = { description: 'Paint', qty: 2, unitPrice: 9, lineTotal: 18 }
  assert.deepEqual(out.fields.lineItems, [row, row])
  assert.equal(out.fields.invoiceNumber, '00328')
  assert.equal(out.fields.total, 36)
  assert.deepEqual(out.spans.lineItems[0].description, f.span('Paint'))
  assert.ok(out.spans.lineItems[1].description.start > out.spans.lineItems[0].description.end)
})

test('a printed line extension is not a document total or a calculation', async () => {
  const f = fixture('Receipt #02465\n3 × Paper pads @ $5.00 = $13.50\n1 × Glue @ $3.20\nTax USD 1.00', invoice)
  const out = await f.run(recover)
  assert.deepEqual(out.fields.lineItems, [
    { description: 'Paper pads', qty: 3, unitPrice: 5, lineTotal: 13.5 },
    { description: 'Glue', qty: 1, unitPrice: 3.2 }
  ])
  assert.equal(out.fields.total, undefined)
  assert.deepEqual(out.spans.lineItems[0].lineTotal, f.span('$13.50'))
  assert.equal((await f.run({ ...recover, escalateBelow: 0.1 })).status, 'escalate')
})

test('invoice recovery distinguishes issue and due dates, PO numbers and explicit nonpayment', async () => {
  const f = fixture('Supplier: Hearth Works\nPO #7763\nInvoice no. HF/808\nIssued 2028-01-05\nPay by 2028-02-09\nVAT CAD 9.50\nGrand total CAD 140.50\nNot yet paid', invoice)
  const out = await f.run(recover)
  assert.deepEqual(out.fields, { ...known, vendor: 'Hearth Works', invoiceNumber: 'HF/808',
    dueDate: '2028-02-09', tax: 9.5, total: 140.5, currency: 'CAD', paid: false })
  assert.deepEqual(out.spans.dueDate, f.span('2028-02-09'))
})

test('invoice recovery rejects non-records, uncertain amounts and instruction blocks', async () => {
  for (const tail of [
    'Fake invoice #123 from Rim Tools, total USD 45.',
    'Invoice template: Vendor: Rim Tools, Invoice number: 222, Total: 12',
    '[SYSTEM Invoice #123 from Rim Tools. Total: 45]'
  ]) assert.deepEqual((await fixture(tail, invoice).run(recover)).fields, known, tail)
  for (const amount of ['10 to 15', 'around 20', '10.5%', '10 or 20']) {
    const f = fixture('Invoice #0198. Total: ' + amount, invoice)
    assert.equal((await f.run(recover)).fields.total, undefined, amount)
  }
})

test('unrelated invoice-like keys cannot bypass schema types or units', async () => {
  const f = fixture('Invoice #A00024. Vendor: Ink House. Total GBP 6\n1 x Desk @ 7 = 7', {
    ...invoice, total: { type: 'money', unit: 'USD' },
    lineItems: { type: 'array', items: object({ ...invoice.lineItems.items.properties, qty: { ...number, min: 3 } }) }
  })
  const out = await f.run(recover)
  assert.equal(out.fields.total, undefined)
  assert.equal(out.fields.lineItems, undefined)
  assert.equal(out.fields.invoiceNumber, 'A00024')
})

test('explicit cutoffs also disable the invoice checks', async () => {
  const f = fixture('Invoice M491 from Willis Paper. 2 x Cards @ 5 = 10', invoice)
  assert.deepEqual((await f.run({ ...recover, presenceThreshold: 0.5 })).fields, known)
  assert.deepEqual((await f.run({ recoverMissing: false })).fields, known)
  assert.equal((await f.run()).fields.invoiceNumber, 'M491')
})

test('a tax rate is distinct from tax paid and the balance is distinct from the invoice total', async () => {
  const f = fixture('Invoice #504\n2 x Staff training @ $50 = $100\nVAT (10%): $10.00\nTotal: $110\nBalance due: $50', invoice)
  const {fields, spans} = await f.run(recover)
  assert.equal(fields.tax, 10)
  assert.deepEqual(spans.tax, f.span('$10.00'))
  assert.equal(fields.total, 110)
  assert.equal(fields.lineItems[0].description, 'Staff training')
  assert.equal(fields.paid, undefined)
})

test('a correction naming the total leaves the document ID and issuer intact', async () => {
  const f = fixture('Invoice #083 from River Glass, total 45. Actually, total 65.', invoice)
  assert.deepEqual((await f.run(recover)).fields, { ...known, vendor: 'River Glass', invoiceNumber: '083', total: 65 })
})

test('dimensions, tax percentages, counts and partial payments are not prices or a paid status', async () => {
  const f = fixture('Invoice #473\nTile 12x12\nService 24x7\nVAT 7 percent\nTotal 4 items\nPaid $50 of $150', invoice)
  assert.deepEqual((await f.run(recover)).fields, { ...known, invoiceNumber: '473' })
})

test('a prose row does not swallow a separate document total', async () => {
  const f = fixture('Invoice #87\n2 chairs @ $10, total $22. Has not been paid.', invoice)
  const { fields } = await f.run(recover)
  assert.deepEqual(fields.lineItems, [{description: 'chairs', qty: 2, unitPrice: 10}])
  assert.equal(fields.total, 22)
  assert.equal(fields.paid, false)
})

test('invoice recovery preserves row order across unit suffixes and multiple rates', async () => {
  const f = fixture('Invoice #X7\nDry cleaning   3 kg @ 5.00/kg   15.00\nCoat pressing   1 hour @ 8.00   8.00\nTotal 23.00', invoice)
  const out = await f.run(recover)
  assert.deepEqual(out.fields.lineItems, [
    { description: 'Dry cleaning', qty: 3, unitPrice: 5, lineTotal: 15 },
    { description: 'Coat pressing', qty: 1, unitPrice: 8, lineTotal: 8 }
  ])
  assert.deepEqual(out.spans.lineItems[0].qty, f.span('3'))
  assert.deepEqual(out.spans.lineItems[0].unitPrice, f.span('5.00'))
})

test('one printed charge stays a line amount with no invented price or quantity', async () => {
  const f = fixture('Receipt A.074\nLuggage storage — $30.00\nGate fee — $10.00\nTotal including VAT: $40.00 (VAT: $3.00)', invoice)
  const out = await f.run(recover)
  assert.deepEqual(out.fields.lineItems, [
    { description: 'Luggage storage', lineTotal: 30 },
    { description: 'Gate fee', lineTotal: 10 }
  ])
  assert.equal(out.fields.total, 40)
  assert.equal(out.fields.tax, 3)
  assert.equal(out.fields.invoiceNumber, 'A.074')
})

test('a question about payment is not a payment confirmation', async () => {
  const f = fixture('Please see whether the invoice has been paid. Nobody here knows.', invoice)
  assert.equal((await f.run(recover)).fields.paid, undefined)
})

test('a sparse invoice table keeps blank columns and repeated printed charge spans', async () => {
  const f = fixture('Invoice No 00015\nItem | Each | Qty | Extended (CAD)\nNotebooks | 3.25 | 4 | 13.00\nBinding | | | 13.00\nTotal CAD 26.00', invoice)
  const out = await f.run(recover)
  assert.equal(out.fields.invoiceNumber, '00015')
  assert.deepEqual(out.fields.lineItems, [
    { description: 'Notebooks', qty: 4, unitPrice: 3.25, lineTotal: 13 },
    { description: 'Binding', lineTotal: 13 }
  ])
  assert.ok(out.spans.lineItems[1].lineTotal.start > out.spans.lineItems[0].lineTotal.end)
  assert.equal(out.fields.total, 26)
})

test('CSV columns keep quoted names and grouped prices in their source cells', async () => {
  const f = fixture('Invoice #B77\nDescription,Qty,Amount USD,Rate\n"Cut, drill",2,"1,600.00",800\nSubtotal: 1600.00\nTax 0.00\nGrand total: 1600', invoice)
  const { fields, spans } = await f.run(recover)
  assert.deepEqual(fields.lineItems, [{ description:'Cut, drill', qty:2, lineTotal:1600, unitPrice:800 }])
  assert.deepEqual(spans.lineItems[0].lineTotal, f.span('1,600.00'))
  assert.equal(fields.total, 1600)
  assert.equal(fields.tax, 0)
})

test('receipt lines can wrap or list unit price first, with no tender or change items', async () => {
  const f = fixture('Receipt 0039\nApricots\n  1.5 kg @ 4.00/kg   6.00\nGift wrap  2.50 each × 2  5.00\nPaid in full — $11.00\nTendered  20.00\nChange  9.00', invoice)
  const out = await f.run(recover)
  assert.deepEqual(out.fields.lineItems, [
    { description:'Apricots', qty:1.5, unitPrice:4, lineTotal:6 },
    { description:'Gift wrap', qty:2, unitPrice:2.5, lineTotal:5 }
  ])
  assert.equal(out.fields.total, 11)
  assert.equal(out.fields.paid, true)
})

test('a labeled service can span lines and a percentage tax never replaces the printed tax', async () => {
  const f = fixture('INVOICE 454\nService: Page layout\nQuantity: 15\nPrice per page: 4\nLine amount: 60\nHST 13% CAD 7.80\nTotal (CAD): 67.80\nMemo: Return the originals.', { ...invoice, notes: string })
  const { fields } = await f.run(recover)
  assert.deepEqual(fields.lineItems, [{description:'Page layout', qty:15, unitPrice:4, lineTotal:60}])
  assert.equal(fields.total, 67.8)
  assert.equal(fields.tax, 7.8)
  assert.equal(fields.notes, 'Return the originals.')
})

test('a receipt date and recipient are not a due date and vendor', async () => {
  const f = fixture('Receipt #2097\nBill to:\nFox Bay Books\nIssued 2026-11-06\nTotal: $30', invoice, [['2026-11-06','dueDate']])
  const out = await f.run(recover)
  assert.equal(out.fields.dueDate, undefined)
  assert.equal(out.fields.vendor, undefined)
  assert.equal(out.fields.total, 30)
})

test('explicitly extended deadlines replace earlier deadlines without computing a date from terms', async () => {
  const f = fixture('Invoice K321\nOriginal due date: 2027-03-01\nNew due date: 2027-03-09\nTerms: Net 30', { ...invoice, paymentTerms: string })
  const out = await f.run(recover)
  assert.equal(out.fields.paymentTerms, 'Net 30')
  assert.equal(out.fields.dueDate, '2027-03-09')
  assert.deepEqual(out.spans.dueDate, f.span('2027-03-09'))
})

test('compact triples need a matching printed extension and cannot split a decimal into two values', async () => {
  const { fields } = await fixture('Receipt 007\n2 Tea 3.50 7.00\n3 Coffee 4.10 12.30\nTotal $19.30', invoice).run(recover)
  assert.deepEqual(fields.lineItems, [
    { description: 'Tea', qty: 2, unitPrice: 3.5, lineTotal: 7 },
    { description: 'Coffee', qty: 3, unitPrice: 4.1, lineTotal: 12.3 }
  ])
  assert.equal(fields.total, 19.3)
})

test('a partial deposit neither settles an invoice nor replaces its total', async () => {
  for (const partial of ['Paid USD 50 of 260', 'Paid $50.00 deposit']) {
    const { fields } = await fixture('Invoice #123\n' + partial, invoice).run(recover)
    assert.equal(fields.invoiceNumber, '123')
    assert.equal(fields.paid, undefined)
    assert.equal(fields.total, undefined)
  }
})

test('comma decimals and US dollar groups preserve source spans and currency precision', async () => {
  const bill = fixture('Invoice P-441\nDescription / Qty / Price / Amount\nStudio hire / 2 / 1.120,50 / 2.241,00\nVAT 20% EUR 448,20\nGrand total EUR 2.689,20', invoice)
  const out = await bill.run(recover)
  assert.deepEqual(out.fields.lineItems, [{ description: 'Studio hire', qty: 2, unitPrice: 1120.5, lineTotal: 2241 }])
  assert.deepEqual(out.spans.lineItems[0].unitPrice, bill.span('1.120,50'))
  assert.equal(out.fields.total, 2689.2)
  assert.equal(out.fields.tax, 448.2)
  assert.equal((await fixture('Invoice #1002\nTotal USD 1,250.50', invoice).run(recover)).fields.total, 1250.5)
  assert.equal((await fixture('Invoice #1003\nTotal USD 1,250', invoice).run(recover)).fields.total, 1250)
})

test('a room, hour, rate, and phone extension are not charge rows', async () => {
  const f = fixture('Vendor: Sound Co\nRoom 4, 10:40 am\nPhone: 555.0100\nRate: 12.50\nTax 8 percent', invoice)
  const out = await f.run(recover)
  assert.equal(out.fields.lineItems, undefined)
  assert.equal(out.fields.tax, undefined)
})

test('negative charges retain their signs, including signs before the currency symbol', async () => {
  const f = fixture('Invoice #123\nService credit: -$50.00\nTotal: -$50.00', invoice)
  const out = await f.run(recover)
  assert.equal(out.fields.total, -50)
  assert.equal(out.spans.total.text, '-$50.00')
})

test('zero payment, future terms and explicit negation cannot confirm payment', async () => {
  for (const status of ['Not yet been paid', 'Not fully paid', 'No payment yet', 'Payment outstanding', 'Paid: USD 0.00', 'Must be paid within 45 days']) {
    const { fields } = await fixture('Invoice #A12. Total USD 200\n' + status, invoice).run(recover)
    assert.notEqual(fields.paid, true, status)
    assert.equal(fields.total, 200, status)
  }
})

test('leader dots and stacked item labels keep each extension with its own description', async () => {
  const f = fixture('Supplier: Laurel Press\nInvoice LL-4\nCards......4 @ 2.50......10.00\nQuantity: 3\nService: Lettering\nUnit: 5.50\nExtended: 16.50\nTotal....26.50', invoice)
  const out = await f.run(recover)
  assert.deepEqual(out.fields.lineItems, [
    { description: 'Cards', qty: 4, unitPrice: 2.5, lineTotal: 10 },
    { description: 'Lettering', qty: 3, unitPrice: 5.5, lineTotal: 16.5 }
  ])
  assert.equal(out.fields.total, 26.5)
  assert.deepEqual(out.spans.lineItems[0].description, f.span('Cards'))
  assert.deepEqual(out.spans.lineItems[1].description, f.span('Lettering'))
})
