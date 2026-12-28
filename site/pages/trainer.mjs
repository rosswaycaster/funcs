import { intentExample } from '/dist/intent-example.mjs'
import { intentCommands, prepareIntent } from '/dist/train-intent.mjs'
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

let matching = false
const intentPrompt = 'Enter a request to see the matching command.'
const commandName = id => id === null ? 'No match' : task.commands.find(c => c.id === id)?.label ?? 'Choose a command'
const blank = () => matching ? { input:'' } : empty()

function mode(intent) {
  matching = intent
  if (intent !== (location.hash === '#intent')) {
    history.replaceState(history.state, '', location.pathname + location.search + (intent ? '#intent' : ''))
  }
  $('tr-guide').href = '/docs/cartridges#' + (intent ? 'train-commands' : 'train-fields')
  $('tr-intent').setAttribute('aria-pressed', intent)
  $('tr-extract').setAttribute('aria-pressed', !intent)
  $('tr-fields-preview').hidden = intent
  $('tr-intent-preview').hidden = !intent
  $('tr-prompt').textContent = intent ? 'Which commands can your app run?' : 'What do you want to extract?'
  $('tr-intro-copy').textContent = intent ? 'Try the video call example. Match “silence me” to Mute Microphone and choose No match for unsupported requests.'
    : 'Start by naming the fields your app needs, or load a set of labeled bird sightings to see how it works.'
  $('tr-create').textContent = intent ? 'Create commands →' : 'Create fields →'
}

function chooseCommand(row) {
  const select = document.createElement('select')
  select.setAttribute('aria-label', 'Expected command')
  select.add(new Option('Choose a command…', ''))
  select.options[0].disabled = true
  for (const c of task.commands) select.add(new Option(c.label, c.id))
  const none = new Option('No match', '')
  select.add(none)
  const group = document.createElement('input')
  group.setAttribute('aria-label', 'Rejection group')
  group.placeholder = 'Optional group, e.g. Stop sharing'
  select.disabled = !row
  select.selectedIndex = row?.output === null ? select.length - 1 : task.commands.findIndex(c => c.id === row?.output) + 1
  group.hidden = row?.output !== null || split === 'test'
  group.value = row?.group ?? ''
  select.onchange = () => {
    row.output = select.value || null
    group.hidden = row.output !== null || split === 'test'
    if (group.hidden) {
      delete row.group
      group.value = ''
    }
    updatePreview()
  }
  group.oninput = () => {
    if (group.value.trim()) row.group = group.value.trim()
    else delete row.group
    changed()
  }
  $('tr-labels').replaceChildren(select, group)
}

function addCommand(command) {
  const line = document.createElement('div')
  line.className = 'tr-command'
  line.dataset.original = command?.id ?? ''
  line.innerHTML = '<input required aria-label="Command label" placeholder="Mute Microphone" maxlength="240">' +
    '<input required aria-label="Command ID" placeholder="mute" maxlength="240">' +
    '<button type="button" aria-label="Remove command" class="pg-link">×</button>'
  const [label, id, remove] = line.children
  label.value = command?.label ?? ''
  id.value = command?.id ?? ''
  let manual = !!command
  id.oninput = () => { manual = true }
  label.oninput = () => {
    if (!manual) id.value = label.value.trim().toLowerCase().replace(/\s+/g, '_')
  }
  remove.onclick = () => line.remove()
  $('tr-fields').append(line)
  return label
}

function saveCommands(fresh) {
  const lines = [...$('tr-fields').children]
  const commands = intentCommands(lines.map(line => ({
    id:line.children[1].value.trim(), label:line.children[0].value.trim()
  })))
  if (fresh) {
    reset({ kind:'intent', commands, examples:[blank()], test:[] }, 'commands')
  } else {
    const ids = new Map(lines.map((line,i) => [line.dataset.original, commands[i].id]))
    const all = [...task.examples,...task.test]
    if (all.some(r => r.output != null && !ids.has(r.output)) &&
        !confirm('Removed commands have examples. Keep their text and clear the labels?')) return
    for (const r of all) if (r.output != null) r.output = ids.get(r.output)
    task.commands = commands
    demo = false
    $('tr-task-name').textContent = 'Your commands'
    $('tr-query').value = ''
    select(split,index)
  }
  changed()
  $('tr-dialog').close()
  $('tr-text').focus()
}

function commandResults(file, trained, predictions) {
  $('tr-advice').textContent = [
    trained.unsupported ? 'The model chose a command for ' + trained.falseMatches + ' of ' + trained.unsupported + ' unsupported requests.'
      : 'Add “No match” test requests to check for false matches.',
    !trained.expected ? 'Add supported requests to measure recall.' :
      !trained.returned ? 'No matches returned. Precision is undefined.' :
      trained.precision <= .9 || trained.recall <= .8 ? 'Review the incorrect matches below.' : '',
    trained.falseMatches ? 'Add similar unsupported examples to training and retest with new requests.' : '',
    'Confirm actions before running them.'
  ].filter(Boolean).join(' ')
  $('tr-review').innerHTML = task.test.map(({input,output},i) => {
    const actual = predictions['test[' + i + ']']
    const note = actual === output ? 'Correct · ' + commandName(actual)
      : 'Expected ' + commandName(output) + ', got ' + commandName(actual)
    return '<article>' + html(input) + '<div>' + html(note) + '</div></article>'
  }).join('')
  $('tr-instructions').textContent = 'Serve ' + file + ' at the root of your site. Keep the original IDs and labels.'
  setCodeBlock($('tr-code'), `import { intent } from '@rosswaycaster/funcs'

const commands = ${JSON.stringify(task.commands, null, 2)}
const palette = await intent.create(commands, {
  cartridge: '/${file}'
})
try {
  const match = await palette.run(${demo ? "'Please silence my mic'" : "'Your request here'"})
  console.log(match.status, match.id)
} finally {
  palette.dispose()
}`)
}

function reset(data, filename, isDemo = false) {
  mode(data.kind === 'intent')
  $('tr-welcome').hidden = true
  $('tr-expected').textContent = matching ? 'Expected command' : 'Expected fields'
  $('tr-edit').textContent = matching ? 'Edit commands' : 'Edit fields'
  $('tr-label-hint').textContent = matching ? 'Choose “No match” for requests the app should decline. Group similar rejections together.'
    : 'Select text above, then click a field name to label it. Leave missing values blank.'
  $('tr-tier').closest('label').hidden = matching
  $('tr-intent-model').hidden = !matching
  $('tr-guidance').textContent = matching ? 'Start with a few requests per command. Aim for 32 varied examples each and include similar requests your app should decline.'
    : 'Start with Light for speed and the smallest download. Standard balances size and accuracy. Pro scored highest on our mixed benchmark.'
  $('tr-editor').hidden = $('tr-controls').hidden = false
  $('tr-task-name').textContent = matching ? (isDemo ? 'Video call controls' : 'Your commands') : isDemo ? 'Bird sightings' : 'Your examples'
  task = data
  name = filename
  demo = isDemo
  dirty = false
  $('tr-query').value = isDemo ? (matching ? 'Please silence my mic' : 'Spotted 7 blue herons at Silver Lake.') : ''
  message('')
  select('examples', 0)
}

// Allow incomplete drafts to round-trip. Full label checks happen before training.
function readDraft(raw) {
  if (raw?.kind === 'intent') return prepareIntent(raw,true)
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
  if (matching) return html(row.input || 'New request') + '<small class="tr-choice">' + html(commandName(row.output)) + '</small>'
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
    : matching ? 'Add requests for each command and label unsupported requests “No match”.' : 'Use at least four examples. Include different ways people might phrase the same thing.'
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
  if (matching) return chooseCommand(row)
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
  $('tr-dialog-help').textContent = matching ? 'Enter a display label and a unique ID for each command.' : 'Define the values to extract from each example.'
  $('tr-field-add').textContent = matching ? '+ Add command' : '+ Add field'
  if (matching) {
    $('tr-dialog-title').textContent = fresh ? 'New commands' : 'Edit commands'
    $('tr-apply').textContent = fresh ? 'Create task' : 'Save commands'
    if (fresh) addCommand()
    else task.commands.forEach(addCommand)
  } else if (fresh) addField()
  else for (const key of keys()) addField(key, task.schema[key])
  $('tr-dialog').showModal()
  $('tr-form').onsubmit = event => {
    event.preventDefault()
    try {
      if (matching) return saveCommands(fresh)
      const mapping = new Map()
      const schema = Object.create(null)
      for (const line of $('tr-fields').children) {
        const [field, type, , options, description] = line.children
        const key = field.value.trim(), old = line.dataset.original
        if (Object.hasOwn(schema, key)) throw Error('Duplicate field name “' + key + '”.')
        const original = task?.schema?.[old]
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
  fitting: 'Training Cartridge',
  base: 'Testing without a Cartridge',
  trained: 'Testing Cartridge'
}

function busy(active) {
  $('tr-mode').inert = $('tr-editor').inert = active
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
  if (!matching && task.examples.length < 4) return message('Add at least four training examples first.')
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
          if (matching) {
            $('tr-found').textContent = data.value ?? 'No match'
            setCodeBlock($('tr-output'), JSON.stringify({status:data.status, id:data.id, value:data.value}, null, 2))
            break
          }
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
    job.postMessage({ type: 'train', task, tier: matching ? 'intent' : $('tr-tier').value, modelBaseUrl: getSiteModelBaseUrl() })
  } catch (error) {
    failed(error.message)
  }
}

function run() {
  const input = $('tr-query').value
  if (!input.trim()) return $('tr-query').focus()
  $('tr-found').textContent = ''
  $('tr-query').readOnly = true
  $('tr-output').textContent = matching ? 'Matching…' : 'Extracting…'
  $('tr-run').disabled = true
  worker.postMessage({ type: 'run', input })
}

function showResults({ bytes, schema, base, trained, predictions }) {
  const tier = matching ? 'intent' : $('tr-tier').value
  $('tr-mode').hidden = true
  $('tr-breakdown-title').textContent = matching ? 'Cartridge scores by command' : 'Cartridge scores by field'
  $('tr-col').textContent = matching ? 'Command' : 'Field'
  $('tr-query').placeholder = matching ? 'Try a new request…' : 'Paste a new example to extract fields…'
  $('tr-run').textContent = matching ? 'Match command' : 'Run extraction'
  const label = tier[0].toUpperCase() + tier.slice(1)
  const file = tier + '-' + name + '.func'
  $('tr-editor').hidden = $('tr-controls').hidden = true
  $('tr-results').hidden = false
  $('tr-title').textContent = label + ' Cartridge ready'
  const model = MANIFEST.models[tier]
  const total = model.rawBytes + MANIFEST.vocabs[model.vocab].rawBytes + bytes.length
  $('tr-summary').textContent = (total / 1e6).toFixed(1) + ' MB with the Cartridge. Trained on ' + task.examples.length + ' examples. Tested on ' + task.test.length +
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
    advice = 'The Cartridge returned no fields, so precision is undefined. Check your labels or try a different model.'
  } else if (lower.length) {
    advice = 'The Cartridge lowered ' + lower.join(' and ') + ' on these examples. Review the misses before using it.'
  }
  $('tr-advice').textContent = advice
  $('tr-breakdown').open = $('tr-misses').open = $('tr-usage').open = false
  $('tr-by-field').innerHTML = Object.entries(trained.byCommand ?? trained.byField).map(([field, score]) =>
    `<tr><th scope="row">${html(field)}</th><td>${score.correct}/${score.expected}</td><td>${percent(score.precision)}</td><td>${percent(score.recall)}</td></tr>`
  ).join('')
  $('tr-download').textContent = 'Download Cartridge · ' + (bytes.length / 1000).toFixed(1) + ' KB'
  $('tr-download').onclick = () => downloadBytes(bytes, file)
  if (matching) commandResults(file,trained,predictions)
  else extractionResults(file,trained,predictions,schema,tier,label)
  mobileResults(file, tier, label, bytes, matching ? { commands: task.commands } : { schema })
  $('tr-title').focus({ preventScroll: true })
  if (!$('pane-train').hidden) {
    const bounds = $('pane-train').getBoundingClientRect()
    if (bounds.top < 65 || bounds.bottom > innerHeight) $('pane-train').scrollIntoView({ block: 'start' })
  }
  $('tr-found').textContent = ''
  $('tr-query').readOnly = false
  $('tr-output').textContent = matching ? intentPrompt : 'Run extraction to see the fields here.'
  $('tr-run').disabled = false
  if ($('tr-query').value.trim()) run()
}

function mobileResults(file, tier, label, bytes, definition) {
  const mobileFile = name + '.mobile.json'
  const cartridgeBase64 = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
  const mobileTask = JSON.stringify({ ...definition, files: { [tier]: file }, cartridgeBase64 })
  $('tr-mobile').open = false
  $('tr-mobile-help').textContent = mobileFile + ' includes the ' + label + ' Cartridge and ' +
    (matching ? 'your commands.' : 'your field definitions.')
  $('tr-mobile-download').onclick = () => downloadBytes(new TextEncoder().encode(mobileTask), mobileFile)
  setCodeBlock($('tr-mobile-command'), 'npx funcs-mobile setup --task ~/Downloads/' + mobileFile)
  setCodeBlock($('tr-mobile-code'), matching ? `import { intent } from '@rosswaycaster/funcs-react-native'

export async function matchCommand(text) {
  const match = await intent(text, '${mobileFile}')
  return match.status === 'resolved' ? match.id : null
}${demo ? "\n\n// await matchCommand('Let me see the sidebar') → 'chat'" : ''}` : `import { extract } from '@rosswaycaster/funcs-react-native'

export function extractFields(text) {
  return extract.async(text, '${mobileFile}', { tier: '${tier}' })
}`)
}

function extractionResults(file,trained,predictions,schema,tier,label) {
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
}

function initTrainer() {
  for (const [id,intent] of [['tr-extract',false],['tr-intent',true]]) {
    $(id).onclick = () => {
      if (intent === matching || !canReplace()) return
      dirty = false
      $('tr-welcome').hidden = false
      $('tr-editor').hidden = $('tr-controls').hidden = true
      message('')
      mode(intent)
    }
  }
  if (location.hash === '#intent') mode(true)
  $('tr-load').onclick = $('tr-example').onclick = () => {
    if (canReplace()) reset(structuredClone(matching ? intentExample : starter), matching ? 'calls' : 'birding', true)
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
    rows().push(blank())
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
  $('tr-field-add').onclick = () => (matching ? addCommand() : addField()).focus()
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
    $('tr-mode').hidden = false
    $('tr-controls').hidden = $('tr-editor').hidden = false
    $('tr-start').focus({ preventScroll: true })
  }
  $('tr-query').oninput = () => {
    $('tr-found').textContent = ''
    $('tr-output').textContent = matching ? intentPrompt : 'Run extraction to see the fields here.'
  }
  $('tr-run').onclick = run
  $('tr-mobile-copy').onclick = () => copyText($('tr-mobile-code').dataset.raw, $('tr-mobile-copy'))
  $('tr-setup-copy').onclick = () => copyText($('tr-mobile-command').dataset.raw, $('tr-setup-copy'))
  $('tr-copy').onclick = () => copyText($('tr-code').dataset.raw, $('tr-copy'))
}

initTrainer()
