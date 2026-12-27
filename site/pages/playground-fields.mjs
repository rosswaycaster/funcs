// Pair extracted values with their original ranges. The textarea owns editing,
// selection and undo. Its underlay only paints the verified source ranges.
import { $, collectSpans, escapeHtml } from '/site/lib/ui.mjs'

const source = $('ext-input')
const underlay = $('ext-spans')
source.addEventListener('scroll', () => { underlay.scrollTop = source.scrollTop })

function paintRanges(text, ranges) {
  const visible = []
  let cursor = 0
  let html = ''
  for (const range of ranges.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const { start, end, text: value, color } = range
    if (start < cursor || end <= start || end > text.length || text.slice(start, end) !== value) continue
    html += escapeHtml(text.slice(cursor, start))
    html += `<mark class="span-hit" data-color="${color}">${escapeHtml(value)}</mark>`
    cursor = end
    visible.push(range)
  }
  underlay.innerHTML = html + escapeHtml(text.slice(cursor)) + '\n'
  underlay.scrollTop = source.scrollTop
  visible.forEach((range, i) => { range.mark = underlay.children[i] })
}

function trace(row, range) {
  const { mark, start, end } = range
  const highlight = () => mark.classList.add('is-active')
  const release = () => mark.classList.remove('is-active')
  row.addEventListener('mouseenter', highlight)
  row.addEventListener('mouseleave', release)
  row.addEventListener('focus', highlight)
  row.addEventListener('blur', release)
  row.addEventListener('click', () => {
    source.focus()
    source.setSelectionRange(start, end)
    const offset = mark.getBoundingClientRect().top - underlay.getBoundingClientRect().top
    if (offset < 0 || offset + mark.offsetHeight > source.clientHeight) {
      source.scrollTop += offset - source.clientHeight / 2
    }
    if (source.getBoundingClientRect().top < 70) source.scrollIntoView({ block: 'center' })
  })
}

export function renderFields(text, result) {
  const ranges = collectSpans(result.spans)
  const byPath = new Map(ranges.map((range, i) => {
    range.color = i % 5
    return [range.path, range]
  }))
  paintRanges(text, ranges)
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
        const items = ranges.filter(range => range.mark && range.path.startsWith(path + '['))
        function syncHighlights() {
          for (const { mark } of items) mark.classList.toggle('is-muted', !group.open)
        }
        syncHighlights()
        group.addEventListener('toggle', syncHighlights)
      }
      parent.append(group)
      return
    }
    const range = byPath.get(path)
    const row = document.createElement(range?.mark ? 'button' : 'div')
    row.className = 'field-row'
    if (range?.mark) {
      row.type = 'button'
      row.dataset.color = range.color
      row.title = `Select “${range.text}” in the input`
      trace(row, range)
    }
    const key = document.createElement('span')
    const content = document.createElement('span')
    key.textContent = name
    content.textContent = String(value)
    row.append(key, content)
    parent.append(row)
  }

  for (const [name, value] of Object.entries(result.fields)) append(fields, name, value, name)
  $('ext-message').textContent = result.question || (!fields.childElementCount ? 'No fields found. Try another example or edit the text.' : '')
}
