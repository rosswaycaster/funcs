import { MANIFEST } from '/dist/models.mjs'
import { $, copyText, downloadBytes, escapeHtml as html, getSiteModelBaseUrl, setCodeBlock } from '../lib/ui.mjs'
import { normalizeLeafValue, validateExtractInputs } from '/dist/extract-neural.mjs'

const types = ['string', 'number', 'money', 'duration', 'percent', 'date', 'email', 'url', 'boolean', 'enum']
const numeric = ['number', 'money', 'duration', 'percent']
const empty = () => ({ input: '', output: {} })
const sighting = (input, count, species, site) => ({
  input, output: Object.fromEntries(Object.entries({ count, species, site }).filter(([, v]) => v != null))
})
const starter = {
  schema: { count: { type: 'number' }, species: { type: 'string' }, site: { type: 'string' } },
  examples: [
    sighting('Spotted 4 barn owls at Willow Farm.', 4, 'barn owls', 'Willow Farm'),
    sighting('I counted 12 mallards near Lake Alice.', 12, 'mallards', 'Lake Alice'),
    sighting('Pine Hill saw 6 blue jays today.', 6, 'blue jays', 'Pine Hill'),
    sighting('At Fern Creek we saw 3 herons.', 3, 'herons', 'Fern Creek'),
    sighting('Saw 5 wrens in Oak Park.', 5, 'wrens', 'Oak Park'),
    sighting('Heard a nightingale at Broad Marsh.', null, 'nightingale', 'Broad Marsh'),
    sighting('No sightings on our 2 hour walk.')
  ],
  test: [
    sighting('Spotted 8 golden eagles at Cedar Ridge.', 8, 'golden eagles', 'Cedar Ridge'),
    sighting('I counted 23 gulls near Brighton Pier.', 23, 'gulls', 'Brighton Pier'),
    sighting('At Red River we saw 15 cranes.', 15, 'cranes', 'Red River'),
    sighting('A flock of 40 starlings flew past East Bank.', 40, 'starlings', 'East Bank'),
    sighting('Heard a robin singing.', null, 'robin'),
    sighting('No birds this morning.')
  ]
}

let task, split, index, dirty, worker, demo, name
const rows = () => task[split]
const current = () => rows()[index]
const keys = () => Object.keys(task.schema)
const message = text => { $('tr-error').textContent = text }
function changed() {
  dirty = true
  message('')
}
const canReplace = () => !dirty || confirm('Replace your edits? Save your examples first to keep your edits.')

function reset(data, filename, isDemo = false) {
  $('tr-welcome').hidden = true
  $('tr-editor').hidden = $('tr-controls').hidden = false
  $('tr-task-name').textContent = isDemo ? 'Bird sightings' : 'Your examples'
  task = data
  name = filename
  demo = isDemo
  dirty = false
  $('tr-query').value = isDemo ? 'Spotted 7 blue herons at Silver Lake.' : ''
  message('')
  select('examples', 0)
}

// Allow incomplete drafts to round-trip. Full label checks happen before training.
function readDraft(raw) {
  const record = v => v && typeof v === 'object' && !Array.isArray(v)
  if (!record(raw?.schema) || !Array.isArray(raw.examples)) throw Error('Choose a task JSON with schema and examples.')
  if (raw.architecture != null && raw.architecture !== 'classic') {
    throw Error('This task needs a different trainer. Open it in the version that created it.')
  }
  const schema = Object.fromEntries(Object.entries(raw.schema).map(([key, value]) =>
    [key, typeof value === 'string' ? { type: value } : value]))
  checkSchema(schema)
  if (raw.test === undefined) raw.test = raw.examples.splice(-Math.ceil(raw.examples.length / 5))
  if (!Array.isArray(raw.test)) throw Error('Test examples must be an array.')
  for (const row of [...raw.examples, ...raw.test]) {
    if (typeof row?.input !== 'string' || !record(row.output) || (row.spans !== undefined && !record(row.spans))) {
      throw Error('Each example needs input text and an output object.')
    }
    for (const key of [...Object.keys(row.output), ...Object.keys(row.spans ?? {})]) {
      if (!Object.hasOwn(schema, key)) throw Error('Unknown field “' + key + '”. Check your schema.')
      if (row.output[key] != null && typeof row.output[key] === 'object') throw Error('Use scalar values for ' + key + '.')
      const span = row.spans?.[key]
      if (span != null && typeof span !== 'string' && !(Array.isArray(span) && span.length === 2 && span.every(Number.isInteger))) {
        throw Error('For ' + key + ', use the exact source text or a pair of offsets.')
      }
    }
    if (row.input.includes('\r')) {
      if (row.spans) throw Error('Use LF line endings for text with span offsets.')
      row.input = row.input.replace(/\r\n?/g, '\n')
    }
  }
  return { schema, examples: raw.examples, test: raw.test }
}

function checkSchema(schema) {
  const fields = Object.entries(schema)
  if (!fields.length || fields.length > 20) throw Error('Use 1 to 20 fields.')
  for (const [key, spec] of fields) {
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(key) || key in Object.prototype || key === 'prototype') {
      throw Error('Use unique field names like species or count, with no spaces.')
    }
    if (!types.includes(spec?.type) || spec.pattern) throw Error('Use a simple field type for ' + key + '.')
  }
  validateExtractInputs('', schema)
}

function preview(row) {
  const spans = []
  keys().forEach((key, i) => {
    if (row.output[key] == null) return
    const hint = row.spans?.[key]
    const value = String(typeof hint === 'string' ? hint : row.output[key])
    const start = row.input.toLowerCase().indexOf(value.toLowerCase())
    const [a, b] = Array.isArray(hint) ? hint : [start, start + value.length]
    if (Number.isInteger(a) && Number.isInteger(b) && a >= 0 && a < b && b <= row.input.length) {
      spans.push({ a, b, color: i % 5 })
    }
  })
  let cursor = 0, out = ''
  for (const { a, b, color } of spans.sort((x, y) => x.a - y.a)) {
    if (a < cursor) continue
    out += html(row.input.slice(cursor, a)) + `<mark data-color="${color}">${html(row.input.slice(a, b))}</mark>`
    cursor = b
  }
  return out + html(row.input.slice(cursor)) || 'New example'
}

function select(group, n) {
  split = group
  index = n
  for (const id of ['examples', 'test']) {
    $('tr-' + id).setAttribute('aria-pressed', id === group)
    $('tr-' + id).textContent = (id === 'test' ? 'Test' : 'Training') + ' · ' + task[id].length
  }
  $('tr-hint').textContent = split === 'test'
    ? 'Add at least one new example to check accuracy. These examples are never used for training.'
    : 'Use at least four examples. Include different ways people might phrase the same thing.'
  const list = $('tr-list')
  list.innerHTML = rows().map((row, i) =>
    `<button aria-pressed="${i === index}" data-row="${i}"><span>${i + 1}</span><span>${preview(row)}</span></button>`
  ).join('') || '<p class="pg-detail">Click + Add example to get started.</p>'
  const active = list.children[index]
  if (active) {
    if (active.offsetTop < list.scrollTop) list.scrollTop = active.offsetTop
    if (active.offsetTop + active.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = active.offsetTop + active.offsetHeight - list.clientHeight
    }
  }
  const row = current()
  $('tr-number').textContent = (split === 'test' ? 'Test example' : 'Example') + (row ? ' ' + (n + 1) : '')
  $('tr-delete').disabled = $('tr-text').disabled = !row
  $('tr-text').value = row?.input ?? ''
  $('tr-text').setSelectionRange(0, 0)
  $('tr-labels').innerHTML = keys().map((key, i) => `
    <div data-color="${i % 5}">
      <button title="Label selected text as ${key}">${key}</button>
      <input aria-label="Expected ${key}" placeholder="${task.schema[key].type}">
    </div>`).join('')
  keys().forEach((key, i) => {
    const [button, field] = $('tr-labels').children[i].children
    field.disabled = button.disabled = !row
    field.value = row?.output[key] ?? ''
    button.onclick = () => {
      const { selectionStart: a, selectionEnd: b } = $('tr-text')
      const text = row.input.slice(a, b).trim()
      if (!text) {
        message('Select the words for ' + key + ' in the example first, or type a value.')
        $('tr-text').focus()
        return
      }
      const spec = task.schema[key]
      const value = normalizeLeafValue(text, spec, spec.type === 'boolean')
      if (!value.ok) return message('Choose a valid ' + spec.type + ' for ' + key + '.')
      const start = row.input.indexOf(text, a)
      row.output[key] = value.value
      row.spans ??= {}
      row.spans[key] = [start, start + text.length]
      field.value = value.value
      updatePreview()
    }
    field.oninput = () => {
      const text = field.value.trim()
      const { type } = task.schema[key]
      delete row.spans?.[key]
      if (!text) delete row.output[key]
      else if (numeric.includes(type) && Number.isFinite(Number(text))) row.output[key] = Number(text)
      else if (type === 'boolean' && /^(true|false)$/i.test(text)) row.output[key] = text.toLowerCase() === 'true'
      else row.output[key] = text
      updatePreview()
    }
  })
}

function updatePreview() {
  changed()
  $('tr-list').children[index].lastElementChild.innerHTML = preview(current())
}

function addField(key = '', spec = { type: 'string' }) {
  const line = document.createElement('div')
  line.dataset.original = key
  line.innerHTML = `<input aria-label="Field name" placeholder="Field name" required>
    <select aria-label="Field type">${types.map(type => '<option>' + type + '</option>').join('')}</select>
    <button type="button" aria-label="Remove field" class="pg-link">×</button>
    <input aria-label="Field options">
    <input aria-label="Field description" placeholder="Optional description, e.g. City of departure">`
  const [field, type, remove, options, description] = line.children
  description.value = spec.description ?? ''
  field.value = key
  type.value = spec.type
  type.onchange = () => {
    const choices = type.value === 'enum'
    options.hidden = !choices && !['duration', 'money', 'number'].includes(type.value)
    options.placeholder = choices ? 'Choices separated by commas' : 'Optional unit, e.g. ' + ({ money: 'USD', duration: 's' }[type.value] ?? 'kg')
    options.value = type.value !== spec.type ? '' : choices ? spec.values.join(', ') : spec.unit ?? ''
  }
  type.onchange()
  remove.onclick = () => line.remove()
  $('tr-fields').append(line)
  return field
}

function editFields(fresh) {
  if (fresh && !canReplace()) return
  $('tr-fields').replaceChildren()
  $('tr-field-error').textContent = ''
  $('tr-dialog-title').textContent = fresh ? 'New task' : 'Edit fields'
  $('tr-apply').textContent = fresh ? 'Create task' : 'Save fields'
  if (fresh) addField()
  else for (const key of keys()) addField(key, task.schema[key])
  $('tr-dialog').showModal()
  $('tr-form').onsubmit = event => {
    event.preventDefault()
    try {
      const mapping = new Map()
      const schema = Object.create(null)
      for (const line of $('tr-fields').children) {
        const [field, type, , options, description] = line.children
        const key = field.value.trim(), old = line.dataset.original
        if (Object.hasOwn(schema, key)) throw Error('Duplicate field name “' + key + '”.')
        const original = task?.schema[old]
        const spec = original?.type === type.value ? { ...original } : { type: type.value }
        if (type.value === 'enum') spec.values = options.value.split(',').map(s => s.trim())
        else if (!options.hidden) {
          if (options.value.trim()) spec.unit = options.value.trim()
          else delete spec.unit
        }
        if (description.value.trim()) spec.description = description.value
        else delete spec.description
        schema[key] = spec
        if (old) mapping.set(old, key)
      }
      checkSchema(schema)
      if (fresh) {
        reset({ schema, examples: [empty()], test: [] }, 'task')
      } else {
        const remap = obj => Object.fromEntries(Object.entries(obj).filter(([k]) => mapping.has(k)).map(([k, v]) => [mapping.get(k), v]))
        for (const row of [...task.examples, ...task.test]) {
          row.output = remap(row.output)
          if (row.spans) row.spans = remap(row.spans)
        }
        task.schema = schema
        $('tr-task-name').textContent = 'Your examples'
        demo = false
        $('tr-query').value = ''
        select(split, index)
      }
      changed()
      $('tr-dialog').close()
      $('tr-text').focus()
    } catch (error) {
      $('tr-field-error').textContent = error.message
    }
  }
}

const stages = {
  loading: 'Loading model files',
  encoding: 'Reading examples',
  fitting: 'Training cartridge',
  base: 'Testing without a cartridge',
  trained: 'Testing cartridge'
}

function busy(active) {
  $('tr-editor').inert = active
  $('tr-tier').disabled = $('tr-start').hidden = active
  $('tr-cancel').hidden = !active
  $('tr-progress').textContent = active ? 'Checking examples…' : 'Save examples to edit them later.'
}

function stop() {
  worker?.terminate()
  worker = null
  busy(false)
}

function failed(reason) {
  stop()
  if (!$('tr-results').hidden) {
    $('tr-query').readOnly = false
    $('tr-output').textContent = reason
    $('tr-run').disabled = true
    return
  }
  const match = reason.match(/^(examples|test)\[(\d+)\]/)
  if (match) select(match[1], Number(match[2]))
  message(reason.replace(/(examples|test)\[(\d+)\]/g, (_, id, i) =>
    (id === 'test' ? 'Test example ' : 'Training example ') + (Number(i) + 1)))
}

function train() {
  message('')
  if (task.examples.length < 4) return message('Add at least four training examples first.')
  if (!task.test.length) {
    select('test', 0)
    return message('Add at least one separate test example to measure accuracy.')
  }
  busy(true)
  try {
    const job = new Worker(new URL('./trainer-worker.mjs', import.meta.url), { type: 'module' })
    worker = job
    job.onerror = event => {
      if (worker === job) failed(event.message || 'Could not load the trainer. Check your connection and retry.')
    }
    job.onmessage = ({ data }) => {
      if (worker !== job) return
      switch (data.type) {
        case 'progress':
          $('tr-progress').textContent = stages[data.stage] + '…' + (data.percent != null ? ' ' + data.percent + '%' : '')
          break
        case 'ready':
          $('runtime-pill').dataset.wasm = 'loaded'
          busy(false)
          showResults(data)
          break
        case 'output':
          $('tr-run').disabled = false
          $('tr-query').readOnly = false
          const missing = keys().filter(key => data.fields[key] == null)
          $('tr-found').textContent = missing.length ? 'No value for ' + missing.join(', ') + '.' : 'All fields returned.'
          setCodeBlock($('tr-output'), JSON.stringify(data.fields, null, 2))
          break
        case 'error':
          if ($('tr-results').hidden) failed(data.message)
          else {
            $('tr-run').disabled = false
            $('tr-query').readOnly = false
            $('tr-output').textContent = data.message
          }
      }
    }
    job.postMessage({ type: 'train', task, tier: $('tr-tier').value, modelBaseUrl: getSiteModelBaseUrl() })
  } catch (error) {
    failed(error.message)
  }
}

function run() {
  const input = $('tr-query').value
  if (!input.trim()) return $('tr-query').focus()
  $('tr-found').textContent = ''
  $('tr-query').readOnly = true
  $('tr-output').textContent = 'Extracting…'
  $('tr-run').disabled = true
  worker.postMessage({ type: 'run', input })
}

function showResults({ bytes, schema, base, trained, predictions }) {
  const tier = $('tr-tier').value
  const label = tier[0].toUpperCase() + tier.slice(1)
  const file = tier + '-' + name + '.func'
  $('tr-editor').hidden = $('tr-controls').hidden = true
  $('tr-results').hidden = false
  $('tr-title').textContent = label + ' cartridge ready'
  const model = MANIFEST.models[tier]
  const total = model.rawBytes + MANIFEST.vocabs[model.vocab].rawBytes + bytes.length
  $('tr-summary').textContent = (total / 1e6).toFixed(1) + ' MB with the cartridge. Trained on ' + task.examples.length + ' examples. Tested on ' + task.test.length +
    ' separate ' + (task.test.length === 1 ? 'example.' : 'examples.') +
    (task.test.length < 10 ? ' This is a small sample.' : '')
  const percent = value => value == null ? '—' : (value * 100).toFixed(1) + '%'
  $('tr-scores').innerHTML = [base, trained].map((score, i) =>
    `<tr><th scope="row">${i ? '+ Cartridge' : label}</th><td>${percent(score.precision)}</td><td>${percent(score.recall)}</td></tr>`
  ).join('')
  const lower = ['precision', 'recall'].filter(k => trained[k] != null && base[k] != null && trained[k] < base[k])
  let advice = ''
  if (!trained.expected) {
    advice = 'No expected fields in this test set. Add some labeled test examples to measure recall.'
  } else if (!trained.returned) {
    advice = 'The cartridge returned no fields, so precision is undefined. Check your labels or try a different model.'
  } else if (lower.length) {
    advice = 'The cartridge lowered ' + lower.join(' and ') + ' on these examples. Review the misses before using it.'
  }
  $('tr-advice').textContent = advice
  $('tr-breakdown').open = $('tr-misses').open = $('tr-usage').open = false
  $('tr-by-field').innerHTML = Object.entries(trained.byField).map(([field, score]) =>
    `<tr><th scope="row">${html(field)}</th><td>${score.correct}/${score.expected}</td><td>${percent(score.precision)}</td><td>${percent(score.recall)}</td></tr>`
  ).join('')
  const issues = new Map()
  for (const { row, field, kind } of trained.errors) {
    if (!issues.has(row)) issues.set(row, [])
    issues.get(row).push({ field, kind })
  }
  $('tr-review').innerHTML = task.test.map(({ input, output }, i) => {
    const row = 'test[' + i + ']'
    const misses = issues.get(row) ?? []
    const notes = misses.map(({ field, kind }) => {
      const expected = html(JSON.stringify(output[field]))
      const found = html(JSON.stringify(predictions[row][field]))
      const detail = kind === 'extra' ? 'unexpected ' + found
        : kind === 'missing' ? 'missed ' + expected : 'expected ' + expected + ', got ' + found
      return '<div><strong>' + html(field) + '</strong> · ' + detail + '</div>'
    })
    return '<article>' + html(input) + (notes.join('') || '<div>All fields matched</div>') + '</article>'
  }).join('')
  $('tr-download').textContent = 'Download cartridge · ' + (bytes.length / 1000).toFixed(1) + ' KB'
  $('tr-download').onclick = () => downloadBytes(bytes, file)
  const mobileFile = name + '.mobile.json'
  const cartridgeBase64 = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
  const mobileTask = JSON.stringify({ schema, files: { [tier]: file }, cartridgeBase64 })
  $('tr-mobile').open = false
  $('tr-mobile-help').textContent = mobileFile + ' includes the ' + label +
    ' cartridge and its field definitions. This is the only file you need to download for mobile.'
  $('tr-mobile-download').onclick = () => downloadBytes(new TextEncoder().encode(mobileTask), mobileFile)
  setCodeBlock($('tr-mobile-command'), 'npx funcs-mobile setup --task ~/Downloads/' + mobileFile)
  setCodeBlock($('tr-mobile-code'), `import { extract } from '@rosswaycaster/funcs-react-native'

const result = await extract.async('Your text here', '${mobileFile}', { tier: '${tier}' })
console.log(result.status, result.fields)`)
  $('tr-instructions').textContent = 'Serve ' + file + ' at the root of your site. Use this schema and the ' + label + ' model together.'
  setCodeBlock($('tr-code'), `import { extract } from '@rosswaycaster/funcs'

const schema = ${JSON.stringify(schema, null, 2)}
const model = await extract.create(schema, {
  tier: '${tier}',
  cartridge: '/${file}'
})

try {
  const result = await model.run(${demo ? "'Spotted 7 blue herons at Silver Lake.'" : "'Your text here'"})
  console.log(result.fields)
} finally {
  model.dispose()
}`)
  $('tr-title').focus({ preventScroll: true })
  if (!$('pane-train').hidden) {
    const bounds = $('pane-train').getBoundingClientRect()
    if (bounds.top < 65 || bounds.bottom > innerHeight) $('pane-train').scrollIntoView({ block: 'start' })
  }
  $('tr-found').textContent = ''
  $('tr-query').readOnly = false
  $('tr-output').textContent = 'Run extraction to see the fields here.'
  $('tr-run').disabled = false
  if ($('tr-query').value.trim()) run()
}

function initTrainer() {
  $('tr-load').onclick = $('tr-example').onclick = () => {
    if (canReplace()) reset(structuredClone(starter), 'birding', true)
  }
  for (const id of ['examples', 'test']) $('tr-' + id).onclick = () => select(id, 0)
  $('tr-list').onclick = e => {
    const row = e.target.closest('[data-row]')
    if (row) {
      select(split, Number(row.dataset.row))
      $('tr-list').children[index].focus({ preventScroll: true })
    }
  }
  $('tr-text').oninput = () => {
    current().input = $('tr-text').value
    delete current().spans
    updatePreview()
  }
  $('tr-add').onclick = () => {
    rows().push(empty())
    changed()
    select(split, rows().length - 1)
    $('tr-text').focus()
  }
  $('tr-delete').onclick = () => {
    rows().splice(index, 1)
    changed()
    select(split, Math.max(0, Math.min(index, rows().length - 1)))
  }
  $('tr-create').onclick = $('tr-new').onclick = () => editFields(true)
  $('tr-edit').onclick = () => editFields(false)
  $('tr-field-add').onclick = () => addField().focus()
  $('tr-close').onclick = () => $('tr-dialog').close()
  $('tr-open').onclick = $('tr-import').onclick = () => $('tr-file').click()
  $('tr-file').onchange = async () => {
    const file = $('tr-file').files[0]
    $('tr-file').value = ''
    if (!file) return
    try {
      const data = readDraft(JSON.parse(await file.text()))
      if (!worker && canReplace()) {
        reset(data, file.name.replace(/(?:\.funcs)?\.json$/i, '').replace(/[^a-z0-9_-]+/gi, '-') || 'task')
      }
    } catch (error) {
      message(error instanceof SyntaxError ? 'Choose a valid JSON file.' : error.message)
    }
  }
  $('tr-save').onclick = () => {
    downloadBytes(new TextEncoder().encode(JSON.stringify(task, null, 2) + '\n'), name + '.json')
    dirty = false
  }
  $('tr-start').onclick = train
  $('tr-cancel').onclick = stop
  $('tr-back').onclick = () => {
    stop()
    $('tr-download').onclick = null
    $('tr-mobile-download').onclick = null
    setCodeBlock($('tr-mobile-code'), '')
    setCodeBlock($('tr-mobile-command'), '')
    $('tr-review').replaceChildren()
    setCodeBlock($('tr-output'), '')
    setCodeBlock($('tr-code'), '')
    $('tr-results').hidden = true
    $('tr-controls').hidden = $('tr-editor').hidden = false
    $('tr-start').focus({ preventScroll: true })
  }
  $('tr-query').oninput = () => {
    $('tr-found').textContent = ''
    $('tr-output').textContent = 'Run extraction to see the fields here.'
  }
  $('tr-run').onclick = run
  $('tr-mobile-copy').onclick = () => copyText($('tr-mobile-code').dataset.raw, $('tr-mobile-copy'))
  $('tr-setup-copy').onclick = () => copyText($('tr-mobile-command').dataset.raw, $('tr-setup-copy'))
  $('tr-copy').onclick = () => copyText($('tr-code').dataset.raw, $('tr-copy'))
}

initTrainer()
