import { extract } from './index.mjs'
import {
  batchSchemaFields, flattenSchemaForNeural, normalizeLeafValue, validateExtractInputs
} from './extract-neural.mjs'
import { validateLeafValue } from './pltc-v2.mjs'

function check(ok, message) {
  if (!ok) throw Error(message)
}

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

export function same(a, b) {
  if (typeof a === 'string' && typeof b === 'string') {
    return a.trim().toLowerCase() === b.trim().toLowerCase()
  }
  return a === b
}

// Prefer exact labels. A span hint disambiguates repeats and normalized values.
function locate(input, key, spec, value, hint, where) {
  const fail = where + '.' + key
  let start, end
  if (Array.isArray(hint)) {
    ;[start, end] = hint
    check(hint.length === 2 && Number.isInteger(start) && Number.isInteger(end) &&
      start >= 0 && end <= input.length && start < end, fail + ' needs [start, end] offsets')
  } else {
    const literal = hint ?? String(value)
    check(typeof literal === 'string' && literal.trim(), fail + ' needs a nonempty span')
    const pattern = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const matches = [...input.matchAll(new RegExp(pattern, 'giu'))].filter(m => {
      const word = /[\p{L}\p{N}]/u
      return !(word.test(literal[0]) && word.test(input[m.index - 1] || '')) &&
        !(word.test(literal.at(-1)) && word.test(input[m.index + literal.length] || ''))
    })
    check(matches.length < 2, fail + ' occurs more than once. Set spans.' + key + ' to [start, end].')
    if (matches.length) {
      start = matches[0].index
      end = start + literal.length
    }
    if (hint === undefined && !['string','enum','boolean'].includes(spec.type)) {
      const result = extract(input, { [key]: spec })
      if (same(result.fields[key], value) && result.spans[key]) {
        ;({ start, end } = result.spans[key])
      }
    }
  }
  check(start !== undefined, fail + ' was not found. Add spans.' + key + ' with the exact source text.')
  const text = input.slice(start, end)
  const actual = normalizeLeafValue(text, spec, spec.type === 'boolean')
  check(actual.ok && same(actual.value, value), fail + ' does not normalize to the expected value. Check type, unit and span.')
  return { key, start, end, text }
}

function textId(text) {
  return text.trim().replace(/\s+/g, ' ').toLowerCase()
}

// Substitute a value for the same field from another training row. Only
// rebalance known spans, without inventing labels or consulting test values.
function variations(rows, seen) {
  const extra = []
  for (const [i, row] of rows.entries()) {
    const labels = row.labels.toSorted((a, b) => a.start - b.start)
    if (!labels.length || labels.some((l, j) => j && l.start < labels[j - 1].end)) continue
    let input = '', cursor = 0
    const swapped = []
    for (const label of labels) {
      let replacement = label
      for (let step = 1; step < rows.length; step++) {
        const other = rows[(i + step) % rows.length].labels.find(l => l.key === label.key)
        if (other && other.text !== label.text) {
          replacement = other
          break
        }
      }
      input += row.input.slice(cursor, label.start)
      const start = input.length
      input += replacement.text
      swapped.push({ ...replacement, start, end: input.length })
      cursor = label.end
    }
    input += row.input.slice(cursor)
    const id = textId(input)
    if (seen.has(id)) continue
    seen.set(id, row.where)
    extra.push({ input, labels: swapped, where: row.where + ' (augmented)' })
  }
  return extra
}

export function prepareTask(task, augment = false) {
  check(record(task) && record(task.schema), 'Expected a task with schema and examples')
  const schema = Object.fromEntries(Object.entries(task.schema).map(([key, field]) =>
    [key, typeof field === 'string' ? { type: field } : field]))
  validateExtractInputs('', schema)
  const keys = Object.keys(schema)
  check(keys.length <= 20, 'Use up to 20 scalar fields per task')
  for (const [key, spec] of Object.entries(schema)) {
    check(/^[A-Za-z_][A-Za-z0-9_]*$/.test(key), 'Use a simple field name instead of ' + key)
    check(!['array','object'].includes(spec.type), key + ' needs a scalar type. Nested training is not supported yet.')
    check(!spec.pattern, 'Use span labels instead of regular expressions')
  }
  check(Array.isArray(task.examples), 'Expected examples as an array of { input, output } pairs')
  const seen = new Map()
  function parse(rows, split) {
    check(Array.isArray(rows) && rows.length, split + ' must contain example pairs')
    return rows.map((row, index) => {
      const where = split + '[' + index + ']'
      check(record(row) && typeof row.input === 'string' && row.input.trim() && record(row.output),
        where + ' needs input text and output fields. Use {} for a negative example.')
      const { input, output, spans = {} } = row
      validateExtractInputs(input, schema)
      const id = textId(input)
      check(!seen.has(id), where + ' duplicates ' + seen.get(id) + '. Use different examples.')
      seen.set(id, where)
      check(record(spans), where + '.spans must map fields to text or offsets')
      for (const key of Object.keys(spans)) {
        check(Object.hasOwn(output, key) && output[key] != null, where + ' has an unused span for ' + key)
      }
      const labels = []
      for (const [key, value] of Object.entries(output)) {
        check(Object.hasOwn(schema, key), where + ' has an unknown field ' + key)
        if (value === null) continue
        const spec = schema[key]
        const valid = validateLeafValue(value, spec)
        check(valid.ok && same(valid.value, value), where + '.' + key + ' expects ' + spec.type)
        if (split === 'examples') labels.push(locate(input, key, spec, value, spans[key], where))
      }
      return { input, output, labels, where }
    })
  }
  const cut = task.test === undefined ? task.examples.length - Math.ceil(task.examples.length / 5) : task.examples.length
  check(cut >= 4, 'Supply 5 or more examples, or 4 training examples and a nonempty test set.')
  const train = parse(task.examples.slice(0, cut), 'examples')
  const test = parse(task.test === undefined ? task.examples.slice(cut) : task.test, 'test')
  for (const key of keys) {
    check(train.some(row => row.output[key] != null), 'No training labels for ' + key + '. Include it before the test split.')
  }
  const extra = augment ? variations(train, seen) : []
  return { schema, train: train.concat(extra), test, augmented: extra.length }
}

export function trainingTokens(engine, schema, rows) {
  const { tokenizer, hiddenDim: d, maxSeqLen } = engine
  const batches = batchSchemaFields(flattenSchemaForNeural(schema), tokenizer, maxSeqLen, 'compact')
  check(batches.length === 1, 'Simplify the schema to fit one window')
  const batch = batches[0]
  const prefix = [tokenizer.clsId, ...batch.flatMap(f => f.tokenIds), tokenizer.sepId]
  const keys = Object.keys(schema)
  const encoded = rows.map(({ input, labels, where }) => {
    const { ids, offsets } = tokenizer.encodeWithOffsets(input)
    check(ids.length && prefix.length + ids.length + 1 <= maxSeqLen, where + ' needs shorter text')
    const targets = ids.map(() => ({ starts: [], ends: [] }))
    for (const { key, start, end, text } of labels) {
      const first = offsets.findIndex(([, b]) => b > start)
      const last = offsets.findLastIndex(([a]) => a < end)
      check(first >= 0 && last >= first && last - first < 24 &&
        input.slice(offsets[first][0], offsets[last][1]).trim() === text,
        where + '.' + key + ' must cover 1–24 complete tokens. Check spaces around the label.')
      targets[first].starts.push(keys.indexOf(key))
      targets[last].ends.push(keys.indexOf(key))
    }
    return { ids, targets }
  })
  return encoded.flatMap(({ ids, targets }) => {
    const features = engine.forwardTokens([...prefix, ...ids, tokenizer.sepId], prefix.length)
    return targets.map((target, i) => {
      const offset = (prefix.length + i) * d
      return { ...target, x: features.subarray(offset, offset + d) }
    })
  })
}
