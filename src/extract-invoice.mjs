// Source-backed checks for Classic invoice schemas. Amounts always come from
// the message. Multiplication only verifies otherwise unlabelled columns.
import { extract } from './extract.mjs'

const number = /[-+]?(?:(?:\d{1,3}(?:\.\d{3})+|\d+),\d{1,2}(?!\d)|(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/.source
const money = /-?(?:(?:USD|EUR|GBP|CAD|JPY)[ \t]*|[$£€¥₹][ \t]*)?/.source + number +
  /(?:[ \t]+(?:USD|EUR|GBP|CAD|JPY)\b)?/.source
// A comma followed by three digits remains a thousands separator.
function decimal(s) {
  const value = s.replace(/[^\d,.-]/g,'')
  return Number(/,\d\d?$/.test(value) ? value.replaceAll('.', '').replace(',', '.') : value.replaceAll(',', ''))
}
const amounts = ['tax', 'subtotal', 'total']
const roles = ['description', 'qty', 'unitPrice', 'lineTotal']
const columns = [/^(?:item|product|service|desc(?:ription)?|article|plan|item name|event|work|details|particulars|name)$/i, /^(?:qty|qt|quantity|units|(?:[\w ]+ )?count|hours|hrs|days)$/i,
  /^(?:unit(?: price| cost)?|price|rate|each|unitprice|(?:price )?per \w+|unit rate|ea)$/i, /^(?:(?:line |row |extended )?(?:total|amount)|extended|extension|sum|line|net|charge|cost|value|ext\.?)$/i]
const nonInvoice = /\b(?:(?:voided|cancell?ed|fake|mock|dummy|hypothetical|pro.?forma|training|draft|demo|example|sample|test|practice) (?:bill|invoice|receipt)|(?:invoice|bill|receipt) (?:(?:is |was )?(?:voided|cancell?ed)|template|example)|(?:quote|estimate|mockup|testing) only|(?:example|sample|training|demo|test) (?:only|data|example|row)|help text says|unit test for|template example|hypothetical date|take (?:all of )?that back|(?:ignore|disregard) (?:the |this )?(?:whole|entire)|do not (?:generate|file|record|extract|process)|(?:draft|void|test|sample|demo|example) only|no (?:actual |real )?(?:invoice|bill|receipt)(?! (?:number|id|date))|not (?:an? )?(?:real )?(?:invoice|bill|receipt))\b/i
const uncertain = /\b(?:maybe|possibly|tentative|estimated?|about|around|approximately|roughly|perhaps|uncertain|either)\b/i

function span(text, start, end) {
  const raw = text.slice(start, end)
  const value = raw.trim()
  start += raw.indexOf(value)
  return { text: value, start, end: start + value.length }
}

// Metadata and adjustments are not merchandise, even when right aligned.
const summary = /\b(?:cancelled|void|ignore|not|price|amount due|balance|subtotal|total|tax|vat|gst|hst|invoice|receipt|discount|^tip|change|cash|settled|paid|vendor|payment|due|postage|shipping|tendered|tender|outstanding|promo|customer|savings|gratuity|^card|visa|credit|refund|rounding|deposit|points|^phone|^rate|amount (?:owed|payable)|currency|order id|freight|remit)\b/i

// Capture order maps to the indices in roles above. The final flag
// requires the three printed values to agree before accepting a row.
// Matches with stronger evidence take precedence over bare charges.
// "M" and "Q" expand to the shared money and quantity grammars.
const tail = /(?:[ \t]*(?:each|hourly|apiece|ea\.?|\/\w+|per (?:square )?\w+))?\)?(?:[ \t]*(?:=|->|for\b|,? *(?:(?:line |row )?(?:amount|total)|extended|line|row)\b|\(|[,|–—]|: +| +)[ \t]*[:=]?[ \t]*(M))?/.source
const patterns = [
  // In compact receipt text, only accept an unlabelled triple if
  // the printed line total agrees with the two operands.
  [/^ *(Q) +([^@=:;|\n]{2,60}?) +(M) +(?:each +)?(M) *$/.source, '1023', true],
  [/^ *([^@=:;|\n]{2,60}?) +(Q) +(M) +(M) *$/.source, '0123', true],
  [/(?:qty|quantity)[:= ]+(Q)\s*\|?\s*(?:(?:item|service|article|description)[:= ]+)?([^|;\n]{1,75})\s*\|?\s*(?:each|unit|price|rate)[:= ]+(M)\s*\|?\s*(?:extended|row|line|total|amount)[:= ]+(M)/.source, '1023'],
  [/^ *([^|;\n]{1,64})\| *(?:qty|quantity)[:= ]+(Q) *\| *(?:unit|price|rate)[:= ]+(M) *\| *(?:line|amount|total)[:= ]+(M)/.source, '0123'],
  [/(?:item|description|service)[:=] *([^\n|;]{1,90}?)\s*[|,;]?\s*(?:ordered )?(?:qty|quantity|count|hours|number of \w+)[:= ]+(Q)\s*[|,;]?\s*(?:list price[^\n]{1,30}\s+)?(?:discounted )?(?:unit(?: \w+)?|hourly charge|each|price(?: per \w+)?|rate)[:= ]+(M)(?:\s*[|,;]?\s*(?:(?:line )?(?:total|amount)|extended)[:= ]+(M))?/.source, '0123'],
  [/^ *([^\n;|]{1,65})\r?\n *(Q)(?: +\w+)?\s*\n *(M)(?: *each)?\s*\n *(M) *$/.source, '0123', true],
  [/^ *([^\n;|]{1,65})\r?\n[ \t]*(Q) +(?:kg|lb|bags?|units?|lbs|g|oz|pcs|hours?) +(?:[@×x]|at) *(M)/.source + tail, '0123'],
  [/^ *([^|;\n]{1,65}?) *\| *(Q)(?: +\w+)? *\| *(M)(?: *each)? *\| *(M) *$/.source, '0123', true],
  [/^ *([^\n;|]{1,65}?) +(?:@ *)?(M) *(?:ea\.?|each|apiece) *[×x] *(Q)/.source + tail, '0213'],
  [/([^;\n|@=()]{1,75}?)[ \t]*[,:–—(|-]?[ \t]*(?:qty\.?|quantity|count) *[:=]? *(Q)[ \t]*[,/|–—-]? *(?:(?:@|at\b|unit(?: (?:price|cost))?|each|price(?: per \w+)?|rate) *[:=]? *)?(M)/.source + tail, '0123'],
  [/([^;\n|@=()]{1,70}?)[ \t]*[,:–—(|-]?[ \t]+\(?(?:[x×] *)?((?!\d{4}  +[a-z])Q)(?: +[a-z]{1,12}){0,2}[ \t]*(?:[x×@,|]|at\b| {2,})[ \t]*(M)/.source + tail, '0123'],
  [/(?<![\w/#$£€¥₹.,+–—-])(Q)(?: *[x×] *| +(?!\w{3} +\d{4} )(?:units? of )?)["']?((?![\d×@])[^:;,\n@=()]{1,65}?)["']?[ \t]*(?:@|\bat\b|\(| {2,}(?=(?:\d|[$£€])[\d.]+ {2,}\d)) *(M)/.source + tail, '1023'],
  [/([^;\n|@=()]{1,60}?)[ \t]*[,:–—|-]?[ \t]+(?:qty|quantity) *[:=]? *(Q)[ ,|–—-]+(?:line |row )?(?:total|amount) *[:=]? *(M)/.source, '013'],
  [/^ *(Q)(?: *[x×] *| +)([^\n|;:@=]{2,55}?) *(?:[/:–—|]+| {2,}) *(M) *$/.source, '103'],
  [/^ *[-•*]? *([^\n|;:]{2,65}?)(?: +[x×] *(Q))? *(?:[:–—]+| \. | {2,}|\|) *(?:flat (?:charge|fee) *)?(M)(?: *extended)? *$/.source, '013']
].map(([source, ...args]) => [new RegExp(source.replace('Q', number).replaceAll('M', money), 'dgim'), ...args])

function rowsIn(text) {
  // Normalize visual separators in a same-length view. All offsets and
  // values below still refer to the original text.
  const layout = text.replace(/\.{2,}| \/ /g, s => s[1] === '/' ? ' | ' : ' '.repeat(s.length))
  const rows = []
  const agrees = (q, p, t) => Math.abs(decimal(q.text) * decimal(p.text) - decimal(t.text)) < 0.011
  function add(row) {
    const d = row.description
    if (!d || !/\p{L}/u.test(d.text) || summary.test(d.text)) return
    const spans = Object.values(row)
    const start = Math.min(...spans.map(s => s.start))
    const end = Math.max(...spans.map(s => s.end))
    if (rows.some(r => start < r.end && end > r.start) || /^(?:[\d%]|[.,]\d|[ \t]*(?:to |[-–—/])\s*\d)/.test(text.slice(end))) return
    rows.push({ row, start, end })
  }

  // Column labels override positional assumptions, including when the
  // unit price precedes the quantity. Keep only the numeric part of a cell.
  let header, csv, cuts
  for (const m of layout.matchAll(/[^\n;\r]+/g)) {
    const comma = csv || /^[^,]{1,25},[^,]{1,25},/.test(m[0]) && !/[|\t]/.test(m[0])
    const grid = /[|\t]/.test(m[0])
    const cells = [...m[0].matchAll(comma ? /(?:^|(?<=,)) *(?:"[^"]*"|[^,]*)/g : grid ? /(?:^|(?<=[|\t]))[^|\t]*/g : /[^ ].*?(?= {2,}|$)/g)]
    if (/^\s*(?:sub.?total|total|tax|balance)\b/i.test(m[0])) header = csv = cuts = null
    if (cells.length < 2) continue
    const ids = cells.map(c => {
      const label = c[0].replace(/\([^)]*\)|\/\w+|[".:$€£]|(?:USD|CAD|JPY|EUR|GBP)\b/gi, '').trim()
      return columns.findIndex(re => re.test(label))
    })
    if (ids.includes(0) && ids.some(id => id > 1)) {
      header = ids
      csv = comma
      // For sparse space-aligned tables use the midpoint of each
      // header gap to locate the amount, preserving unprinted fields.
      cuts = !grid && !csv && cells.map((c,i) => i ? (c.index + cells[i-1].index + cells[i-1][0].length)/2 : 0)
      continue
    }
    if (comma && !csv) continue
    let order = header || (/^\d[\d,.]*$/.test(cells[0][0].trim()) ? [1, 0, 2, 3] : [0, 1, 2, 3])
    if (order.length !== cells.length) {
      if (!cuts || grid || cells.length > order.length) continue
      order = cells.map((c,i) => header[cuts.findLastIndex(x => x <= c.index + (i ? c[0].length/2 : 0))])
      if (new Set(order).size !== cells.length) continue
    }
    const row = {}
    for (const [i, j] of order.entries()) {
      if (j < 0) continue
      const c = cells[i]
      const value = c[0].trim().replace(/^"|"$/g, '')
      const part = j ? value.match(new RegExp('^(?:@ *)?(' + (j === 1 ? number : money) + ')(?![\\d/:-]|[.,]\\d)', 'i'))?.[1] : value
      if (part) {
        const at = m.index + c.index + c[0].indexOf(part)
        row[roles[j]] = span(text, at, at + part.length)
      }
    }
    const { qty, unitPrice, lineTotal } = row
    if (header ? unitPrice || lineTotal : qty && unitPrice && lineTotal && agrees(qty, unitPrice, lineTotal)) add(row)
  }

  for (const [re, order, verify] of patterns) {
    for (const m of layout.matchAll(re)) {
      const row = {}
      for (const [i, j] of [...order].entries()) {
        if (m[i + 1]) row[roles[j]] = span(text, ...m.indices[i + 1])
      }
      const { description: d, qty, unitPrice, lineTotal } = row
      if (verify && !agrees(qty, unitPrice, lineTotal)) continue
      const name = d.text.split(/(?:[.:]\s+|,\s+(?:plus |and )|\) and |\s+—\s+|\s{2,})/).pop()
        .replace(/^(?:line \d+ [·:-] *|[-•*]\s*|,\s*(?:plus |and )?|and |the breakdown is |(?:line )?items?\s*[:#-]?\s+|["'])/i, '').replace(/[\s,.:/"'–—(-]+$/, '')
      if (!name || /^(?:plus|and|the breakdown is)$/i.test(name) || (!qty && /\d$/.test(name))) continue
      const at = d.start + d.text.lastIndexOf(name)
      row.description = span(text, at, at + name.length)
      if (unitPrice && order !== '0213') {
        const cue = text.slice(qty.end, unitPrice.start)
        const direct = /[@(]|\bat\b|unit |price|rate/i.test(cue)
        if (lineTotal) {
          const gap = text.slice(unitPrice.end, lineTotal.start)
          if (!agrees(qty, unitPrice, lineTotal) && !/(?:=|line |row |extended)/i.test(gap)) delete row.lineTotal
        }
        if (!row.lineTotal && !direct && !(/[x×]/.test(cue) && /[a-z$£€¥₹.]/i.test(unitPrice.text))) continue
      } else if (!qty && !/[$€£¥₹.]|[A-Z]{3}/.test(lineTotal.text)) continue
      add(row)
    }
  }
  return rows.sort((a, b) => a.start - b.start)
}

// Only specialize schemas that identify both a document and its issuer.
// Unknown columns, unit constraints and custom patterns stay with Classic.
export function recoverInvoice(text, schema, result, blocked, validate) {
  const { fields, spans, issues, candidates, confidences } = result
  // Long runs of dots also become spaces in the row layout. Bound both
  // before trying the quantity and price grammars.
  if (schema.invoiceNumber?.type !== 'string' || schema.vendor?.type !== 'string' ||
      schema.total?.type !== 'money' || text.length > 8000 || /[. \t]{48}/.test(text)) return
  function clear(key) {
    delete fields[key]
    delete spans[key]
    for (const list of [issues, candidates]) {
      for (let i = list.length - 1; i >= 0; i--) {
        const name = list[i].field
        if (name === key || name?.startsWith(key + '[')) list.splice(i, 1)
      }
    }
  }
  if (nonInvoice.test(text)) {
    for (const key of ['vendor','invoiceNumber','subtotal','tax','total','currency','paymentTerms','paid','dueDate','notes','lineItems']) clear(key)
    return
  }
  if (/(?<!@)\b(?:example|template|fake|translate|suppose|what if|hypothetically|for illustration)\b/i.test(text)) return
  if (!/\b(?:invoice|inv|receipt|bill|merchant|vendor|supplier|biller|subtotal|vat|payment terms|amount due|total paid|tax)\b/i.test(text)) return
  const invalidAmount = /^[ \t]*(?:[?%]|(?:or|to(?= [£$€\d])|approx|approximately|estimated|percent|items?|units?|hours?|days?)\b)/i
  const partialPayment = /^[ \t]*:?[ \t]*(?:(?:[A-Z]{3} +)?[$£€¥₹]?(?:0(?:\.0+)?(?![\d.]|,\d)|[\d.,]+ +(?:towards?|of|deposit|advance)\b)|shipping\b)/i
  // Check both the model and our literal offers. A due condition, question
  // or partial amount is insufficient evidence of settlement.
  const conditional = s => /\b(?:if|when|once|be|being|to|will|unless|partially)\s+$/i.test(text.slice(0,s.start)) ||
    /\bwhether\b[^.?!\n]*$/i.test(text.slice(0,s.start)) || partialPayment.test(text.slice(s.end)) ||
    /^[ \t]*(?:[?=]|:(?!\s*[$£€¥\d]| *[A-Z]{3} \d)|(?:status|unknown|later|next|partially|pending|by mistake|in error)\b)/i.test(text.slice(s.end)) ||
    /^(?:paid|settled)$/i.test(s.text) && /^\s*(?:on request|if |upon |after |before |in part|when |within |by \d)/i.test(text.slice(s.end))
  // The generic literal pass can also match "total 4 items" and "paid $5 of $30".
  for (const key of amounts) {
    if (schema[key]?.type === 'money' && spans[key] && invalidAmount.test(text.slice(spans[key].end))) clear(key)
  }
  if (spans.paid && conditional(spans.paid)) clear('paid')
  const options = new Map()
  function offer(key, s, value = s.text, rank = 1) {
    const spec = schema[key]
    if ((key === 'paid' && spec?.type !== 'boolean') ||
        (['paymentTerms', 'notes'].includes(key) && spec?.type !== 'string')) return
    if (!spec || spec.unit || spec.pattern || !s.text ||
        /^(?:none|n\/a|missing|unknown|null|pending|tbd|not provided)$/i.test(s.text)) return
    const prefix = text.slice(Math.max(0, s.start - 55), s.start).split(/[;\n]|[.,](?!\d)/).pop()
    // In "Invoice No 0007", include the abbreviation in the guard's
    // context span so "No" alone isn't interpreted as a negation.
    const no = key === 'invoiceNumber' && text.slice(0,s.start).match(/\bno[ \t]+$/i)
    if (uncertain.test(prefix) || /\b(?:earlier|previous|old|ignore|wrong|instead of)\b/i.test(prefix) ||
        blocked(no ? span(text,no.index,s.end) : s, spec, value, key) || (spec.type === 'money' && invalidAmount.test(text.slice(s.end)))) return
    const valid = validate(value, spec, key)
    if (!valid.ok) return
    if (/\b(?:corrected|correction|revised|actually|i meant|instead|updated|now|new|extended|moved)\b/i.test(prefix)) rank += 4
    const old = options.get(key)
    if (!old || rank > old.rank) options.set(key, { s, value: valid.value, rank })
    else if (old.rank === rank && old.value !== valid.value) old.conflict = true
  }
  function scan(re, fn) {
    for (const m of text.matchAll(re)) fn(span(text, ...m.indices[1]), m)
  }

  // Prefer a document ID to a generic number or reference. Preserve zeros
  // and embedded punctuation, but don't promote dates or purchase orders.
  scan(/(?:\b(?:invoice|receipt|bill|inv)\b\.?[ \t,|]*(?:(?:identifier|id|number|num|n°|no|ref(?:erence)?)\b\.?)?|(?:^|[|•;,])\s*(?:id|number|no\.?|ref\.?|(?=#))(?=\W)|\binvoice_(?:no|id|number))[ \t]*(?:(?:is|was) +)?[:=# "•–—\t]*([a-z\d](?:[\w/-]|[.:](?=\w)){0,40})(?![\w/-]|[.,]\d)/dgim,
    (s, m) => {
      if (/\d/.test(s.text) && !/^(?:\d{4}[-/.]\d\d[-/.]\d\d|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})$|^PO[-/]/i.test(s.text) &&
          !(s.text.length <= 2 && /^ +(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\b/i.test(text.slice(s.end))) &&
          !/^\d+[:.]\d{2}$/.test(s.text))
        offer('invoiceNumber', s, s.text, /invoice|receipt|bill|inv\b/i.test(m[0]) ? 3 : 2)
    })
  const issuer = /(\p{Lu}[\p{L}\d'’&.+-]*(?:[ \t]+(?:(?:of|and|to|de|des|du|the|&)[ \t]+)?[\p{Lu}\d][\p{L}\d'’&.+-]*){0,6})/.source
  const title = new RegExp('^'+issuer,'u')
  function vendor(s, rank) {
    const name = s.text.split(/ {2,}|\t|(?<!\b\w)\.\s/)[0].replace(/ +(?:Invoice|Receipt|Total|Tax|Due|Subtotal|Amount|Paid|USD|EUR|GBP|CAD|JPY)\b.*$/, '')
    const value = /\b(?:Co|Inc|Ltd|Corp|B\.V)\.$/i.test(name) ? name : name.replace(/\.$/, '')
    if (summary.test(value) || /^(?:Bill|No|Yes|Date|Unit|Rate|Line|Each|Extended|For|Copy|Cardholder|Accounts|Thanks?|Thank|Page|Register|Terms|Item|Qty|Description|Service|From|To|Table|Ship|Store|Order|ID|Number|Issued|Please|Dear|Hi|Status|Net|Bill To|USD|CAD|GBP|EUR|JPY)\b/i.test(value)) return
    offer('vendor',span(text,s.start,s.start+value.length),value,rank)
  }
  for (const hit of text.matchAll(/(?:\b(vendor|supplier|biller|issuer|payee|merchant|seller|issued by|billed by|sold by|from|(?:riding|staying|shopping) with|(?:account|invoice [\w/-]+) with)\b|^ *by\b)[ \t]*(?:(?:is|was|name)\b[ \t]*)?[:= "–—\t]*/gim)) {
    const start = hit.index + hit[0].length
    const name = text.slice(start, start + 90).match(title)?.[1]
    const labeled = hit[1]?.toLowerCase() !== 'from' || /[:=]/.test(hit[0])
    if (name && (labeled || hit.index === 0 || /\b(?:bill|invoice|receipt|inv)\b/i.test(text.slice(Math.max(0,start-60), start))))
      vendor(span(text,start,start+name.length),labeled ? 4 : 3)
  }
  // Letterhead next to a document heading and organization signatures
  // are weaker than an explicit issuer. Never select a billed recipient.
  const document = /(?:invoice|receipt|bill|inv)\b/i
  for (const m of text.matchAll(/[^|•\r\n;]+/g)) {
    const part = span(text,m.index,m.index+m[0].length)
    const name = part.text.replace(/^(?:(?:cash sale|shop copy) +|[-–—] *)|, *(?:billing|accounts.*)$/gi,'').split(/ +[-–—/] +| {2,}/).shift()
      .replace(/ +(?:(?:sent|issued|emailed|submitted) +(?:(?:us|an?|the) +){0,2}|(?:tax )?(?:invoice|receipt|bill)\b).*$/i,'')
    if (!name.includes(' ') || name !== name.match(title)?.[1] || /\d{3}|\dx\d|[ \t]{2}| to /i.test(name)) continue
    const at = part.start + part.text.indexOf(name)
    const before = text.slice(0,at)
    const after = text.slice(at+name.length)
    if (!/(?:to|customer|client|for|attention) *:? *\n? *$/i.test(before) && ((at < 100 && document.test(text.slice(0,160))) ||
        (!after.trim() || /^\s*accounts (?:receivable|payable)/i.test(after)) && /\n/.test(before)))
      vendor(span(text,at,at+name.length),2)
  }
  scan(/\b((?:\d{1,2}\/\d{1,2}\s+)?net[ \t]*\d{1,3}(?: days)?|(?:due|payable) (?:on|upon) receipt|cash on delivery|due immediately|pay(?:able)? within \d+ days)\b/dgi,
    s => offer('paymentTerms', s, s.text, 2))
  scan(/\b(?:notes?(?: to \w+)?|memo(?: reads)?|remarks?|comments?|terms?(?: of payment)?)(?:[ \t]*[:=]| are|[ \t]{2,})[ \t]*(?:still )?["']?([^\n;|]{1,180})/dgi,
    (s, m) => {
      const terms = /^term/i.test(m[0])
      // Standalone memo lines keep their punctuation. Within prose,
      // a period closes the surrounding sentence.
      const standalone = !terms && /^\s*(?:\w+ *)?$/.test(text.slice(text.lastIndexOf('\n',m.index)+1,m.index))
      const value = s.text.split(/\.\s+|,\s*(?=(?:due|paid|notes?|invoice|tax|total|terms|currency)\b)/i)[0].replace(standalone ? /['",]+$/ : /['".,]+$/, '')
      if (!terms || value.length < 70 && !value.includes('?'))
        offer(terms ? 'paymentTerms' : 'notes', span(text, s.start, s.start + value.length), value, 3)
    })
  scan(/\b((unpaid|nothing paid|no (?:funds received|payment yet)|awaiting payment|outstanding in full|(?:still )?owe\b|payment (?:(?:is|has been) )?(?:outstanding|not (?:yet )?(?:made|received))|invoice (?:is|remains) open|(?:not|never|(?:was|is|have|has)n['’]t) (?:(?:been|yet|fully) ){0,3}(?:paid|settled)|no payment (?:has been |was )?(?:made|received))|(?:payment )?status[:=] *(?:cleared|overdue|open)|(?:paid|settled)\s*[:=?]\s*(?:yes|no|true|false|[01](?![.,]\d))|payment (?:completed?|successful|received|cleared)|received (?:your )?payment|(?:paid|settled)(?: in full)?)\b/dgi,
    (s, m) => {
      if (!conditional(s) && !/^[a-z ]{0,32}\?/i.test(text.slice(s.end)))
        offer('paid', s, !m[2] && !/\b(?:no|0|false|overdue|open)$/i.test(s.text), 2)
    })
  if (schema.currency?.type === 'enum') scan(/(?<![\w/-])([A-Z]{3})(?![\w/-])/dg, s => offer('currency', s))
  if (schema.dueDate?.type === 'date') {
    const date = spans.dueDate
    if (date && !/\b(?:pay|payment|due|payable|deadline|by|remit)\b/i.test(text.slice(Math.max(0,date.start-40),date.start))) clear('dueDate')
    for (const hit of text.matchAll(/\b(?:due(?: date)?|pay no later than|pay(?:able)? by|payment (?:deadline|date required)|payable|extended to|(?:to pay|due)[^\n]{1,25}? by)\s*(?:(?:is|on|by|of|to|after extension|passed on|\w+day,|moved to|now|changed from [^\n]{1,25}? to|:|=|")\s*){0,3}/gi)) {
      const start = hit.index + hit[0].length
      const date = extract(text.slice(start, start + 32), { d: { type: 'date' } })
      const d = date.spans.d
      if (d && !d.start && !/[\w/-]/.test(text[start + d.end] || '')) offer('dueDate', span(text, start, start + d.end), date.fields.d, 2)
    }
  }

  const list = schema.lineItems?.items?.properties
  const rows = rowsIn(text).filter(r => {
    const part = span(text, r.start, r.end)
    return !blocked(part, {type:'string'}) && !uncertain.test(part.text)
  })
  const inRow = s => rows.some(r => r.start <= s.start && r.end >= s.end)
  // Suppress ungrounded document guesses at item prices, reference
  // numbers and range endpoints. Only rely on explicit currency codes.
  for (const key of amounts) {
    const s = spans[key]
    if (s && schema[key]?.type === 'money' && !schema[key].unit &&
        (inRow(s) || /\b(?:between\b[^;\n]{1,20} and|auth code|reference|trans\.?) *[:#]? *[$£€]?$/i.test(text.slice(0,s.start)))) clear(key)
  }
  if (spans.currency && schema.currency?.type === 'enum' && !text.toUpperCase().includes(fields.currency)) clear('currency')
  for (const key of ['notes','paymentTerms']) {
    const s = spans[key]
    if (s && schema[key]?.type === 'string' && !schema[key].pattern && (inRow(s) ||
        !/\p{L}/u.test(s.text) || /^(?:paid|settled|payment|total|tax|due|subtotal|balance|change|thank you|tendered|outstanding)\b/i.test(s.text))) clear(key)
  }
  function amount(s, label) {
    if (inRow(s) || /^(?:[\w%]|[.,]\d| *[-–—/]\s*[$£€¥]?\d)/.test(text.slice(s.end)) ||
        /\b(?:line|item|row|unit|extended)\s*(?:total|amount)\D{0,12}$/i.test(text.slice(0,s.start))) return
    const key = /sub|before|pre.tax|^net/i.test(label) ? 'subtotal' : /^(?:(?:sales |consumption )?tax|vat|[hg]st)$/i.test(label) ? 'tax' : 'total'
    const rank = /grand|invoice total|receipt total|final total/i.test(label) ? 4 : /total/i.test(label) ? 3 : 2
    if (schema[key]?.type === 'money') offer(key, s, decimal(s.text), rank)
  }
  // Consume modifiers between labels and prices (rates, currency and
  // leaders). Do not use the first number in a tax percentage as tax.
  scan(new RegExp(/\b(sub[ -]?total|net amount|before (?:tax|vat)|pre.tax|(?:sales |consumption )?tax|vat|[hg]st|(?:(?:grand|invoice|receipt|final|order) )?total(?: before tax| payable| amount| incl(?:uding|\.?) (?:tax|vat)| to remit| to pay)?|to pay|payable|amount (?:due|paid|payable|outstanding)|balance due|please remit|(?:owe|send) the full|comes to|(?:paid|settled) in full|paid)\b\s*(?:(?:(?:is|of|was|came to|paid|unpaid|due|now|fare|unchanged|included|exempt|charged|invoiced|collected|at|to|in [a-z]{3})\b|\([a-z]{3}\)|[.:=(@|–—]+(?![.:=(@|–—])|\(?\d+(?:\.\d+)? *%\)?)\s*){0,4}(M)/.source.replace('M', money), 'dgi'),
    (label, m) => {
      const s = span(text, ...m.indices[2])
      if (/^(?:amount )?paid$/i.test(label.text) && (partialPayment.test(text.slice(label.end)) || /^paid$/i.test(label.text) && !/[A-Z$€£¥₹.]/.test(s.text))) return
      amount(s, label.text)
    })
  scan(new RegExp(/(?:^|\s)(M)[ \t]+(?:(?:in|is) )?((?:sales )?tax|vat|[hg]st|sub[ -]?total|before tax|total)\b/.source.replace('M', money), 'dgi'),
    (s, m) => {
      if (!/^ +(?:items?|units?)\b/i.test(text.slice(m.index+m[0].length)) && !/\b(?:tax|vat|[hg]st|total|subtotal|paid|amount)\s*[:=]?\s*$/i.test(text.slice(0,s.start))) amount(s, m[2])
    })

  scan(new RegExp(/\b(?:invoice|bill|receipt)(?: +#?[\w/-]+)? +(?:for|is for|came to)\s+(M)/.source.replace('M', money), 'dgi'),
    s => { if (/[A-Z$€£¥₹.]/.test(s.text)) amount(s, 'total') })
  for (const [key, hit] of options) {
    if (hit.conflict) continue
    if (amounts.includes(key)) {
      for (const other of amounts) {
        const s = spans[other]
        if (key !== other && !options.has(other) && s && s.start < hit.s.end && hit.s.start < s.end) clear(other)
      }
    }
    if (fields[key] === hit.value) continue
    const previous = spans[key]
    if (previous && hit.rank === 1) continue
    clear(key)
    fields[key] = hit.value
    spans[key] = hit.s
    confidences.push(0)
  }

  if (!list || roles.some((k, i) => list[k]?.type !== ['string','number','money','money'][i] ||
      list[k].unit || list[k].pattern) || Object.keys(list).length !== roles.length) return
  // Keep grounded rows outside a parsed block. A stray description
  // (often a header or a customer name) alone must not veto the table.
  for (const s of spans.lineItems || []) {
    const d = s.description
    if (!d || summary.test(d.text) || /[\n;]|^(?:plant|register|store|table|room|account|reference)\b/i.test(d.text) || rows.some(r => d.start < r.end && d.end > r.start)) continue
    if ([s.qty,s.unitPrice,s.lineTotal].some(n => n && !inRow(n) &&
        !/[\n;]/.test(text.slice(Math.min(d.start,n.start),Math.max(d.end,n.end))))) return
  }
  if (!rows.length) {
    if (spans.lineItems?.every(s => !s.description || summary.test(s.description.text) ||
        spans.vendor?.start === s.description.start || /(?:customer|bill to|ship to|client)\s*:? *$/i.test(text.slice(0,s.description.start)))) clear('lineItems')
    return
  }
  const items = []
  for (const {row} of rows) {
    const item = {}
    for (const k of roles) {
      if (!row[k]) {
        if (list[k].required) return
        if (list[k].nullable) item[k] = row[k] = null
        continue
      }
      const v = k === 'description' ? row[k].text : decimal(row[k].text)
      if (!validate(v, list[k], 'lineItems[].' + k).ok) return
      item[k] = v
    }
    items.push(item)
  }
  if (items.length !== fields.lineItems?.length || items.some((row, i) => roles.some(k => fields.lineItems[i][k] !== row[k]))) {
    clear('lineItems')
    fields.lineItems = items
    spans.lineItems = rows.map(r => r.row)
    confidences.push(0)
  }
}
