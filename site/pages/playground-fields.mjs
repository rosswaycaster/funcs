// Pair extracted values with their original ranges. The textarea owns editing,
// selection and undo. Its underlay only paints the verified source ranges.
import { $, collectSpans, escapeHtml, flattenSchemaFields } from '/site/lib/ui.mjs'

const source = $('ext-input')
const underlay = $('ext-spans')
source.addEventListener('scroll', () => { underlay.scrollTop = source.scrollTop })

// Wrap long names at path and word boundaries without changing the copied key.
export function fieldName(name) {
  const label = document.createElement('span')
  for (const part of name.split(/(?<=\.)|(?<=[a-z])(?=[A-Z])/)) {
    if (label.hasChildNodes()) label.append(document.createElement('wbr'))
    label.append(part)
  }
  return label
}

// Reserve the scalar colors by schema path so the same field keeps its
// color when another field is missing or the user switches presets.
function colorFields(ranges, schema) {
  const paths = flattenSchemaFields(schema).filter(path => !path.includes('[]'))
  const colors = new Map(paths.map((path, i) => [path, i]))
  for (const range of ranges) {
    if (!colors.has(range.path)) colors.set(range.path, colors.size)
    range.color = colors.get(range.path)
  }
}

function setColor(el, index) {
  el.dataset.color = index
  // An expanded list can contain many more values than the fixed palette.
  if (index >= 18) {
    const hue = (index * 137.508) % 360
    el.style.setProperty('--tint', `hsl(${hue} 70% ${index % 2 ? 81 : 71}%)`)
  }
}

function paintRanges(text, ranges, priority) {
  const visible = []
  let cursor = 0
  let html = ''
  for (const range of ranges) {
    range.mark = null
    const { start, end, text: value } = range
    if (start < cursor) continue
    if (priority && priority !== range && start < priority.end && end > priority.start) continue
    html += escapeHtml(text.slice(cursor, start))
    html += `<mark class="span-hit">${escapeHtml(value)}</mark>`
    cursor = end
    visible.push(range)
  }
  underlay.innerHTML = html + escapeHtml(text.slice(cursor)) + '\n'
  underlay.scrollTop = source.scrollTop
  visible.forEach((range, i) => {
    range.mark = underlay.children[i]
    setColor(range.mark, range.color)
    if (range.muted) range.mark.classList.add('is-muted')
  })
}

function trace(row, range, focusRange) {
  const { start, end } = range
  const highlight = () => focusRange(range)
  const release = () => focusRange(null)
  row.addEventListener('mouseenter', highlight)
  row.addEventListener('mouseleave', release)
  row.addEventListener('focus', highlight)
  row.addEventListener('blur', release)
  row.addEventListener('click', () => {
    highlight()
    const { mark } = range
    const offset = mark.getBoundingClientRect().top - underlay.getBoundingClientRect().top
    const height = mark.offsetHeight
    source.focus()
    source.setSelectionRange(start, end)
    if (offset < 0 || offset + height > source.clientHeight) {
      source.scrollTop += offset - source.clientHeight / 2
    }
    if (source.getBoundingClientRect().top < 70) source.scrollIntoView({ block: 'center' })
  })
}

export function renderFields(text, result, schema) {
  const ranges = collectSpans(result.spans).filter(({ start, end, text: value }) =>
    start >= 0 && end > start && end <= text.length && text.slice(start, end) === value)
  colorFields(ranges, schema)
  const byPath = new Map(ranges.map(range => [range.path, range]))
  // Earliest finish keeps the most non-overlapping highlights visible. When
  // ranges overlap, temporarily give the selected field its full source span.
  ranges.sort((a, b) => a.end - b.end || b.start - a.start)
  paintRanges(text, ranges)
  let active = null
  let overlapping = false
  function focusRange(range) {
    if (active === range) return
    active?.mark?.classList.remove('is-active')
    if (overlapping || (range && !range.mark)) {
      paintRanges(text, ranges, range)
      overlapping = !!range
    }
    active = range
    active?.mark.classList.add('is-active')
  }
  const fields = $('ext-fields')
  fields.replaceChildren()

  function append(parent, name, value, path) {
    if (value && typeof value === 'object') {
      const group = document.createElement('details')
      group.className = 'pg-nested'
      const summary = document.createElement('summary')
      summary.textContent = Array.isArray(value) ? `${name} (${value.length})` : name
      group.open = !Array.isArray(value)
      group.append(summary)
      for (const [key, child] of Object.entries(value)) {
        if (Array.isArray(value)) append(group, `Item ${Number(key) + 1}`, child, `${path}[${key}]`)
        else append(group, key, child, `${path}.${key}`)
      }
      if (Array.isArray(value)) {
        // Keep item details quiet until the corresponding list is expanded.
        const items = ranges.filter(range => range.path.startsWith(path + '['))
        function syncHighlights() {
          for (const range of items) {
            range.muted = !group.open
            range.mark?.classList.toggle('is-muted', range.muted)
          }
        }
        syncHighlights()
        group.addEventListener('toggle', syncHighlights)
      }
      parent.append(group)
      return
    }
    const range = byPath.get(path)
    const row = document.createElement(range ? 'button' : 'div')
    row.className = 'field-row'
    if (range) {
      row.type = 'button'
      setColor(row, range.color)
      row.title = `Select “${range.text}” in the input`
      trace(row, range, focusRange)
    }
    const content = document.createElement('span')
    content.textContent = String(value)
    row.append(fieldName(name), content)
    parent.append(row)
  }

  for (const [name, value] of Object.entries(result.fields)) append(fields, name, value, name)
  $('ext-message').textContent = result.question || (!fields.childElementCount ? 'No fields found. Try another example or edit the text.' : '')
}
