import { fitProbe, segments } from './hybrid-probe.mjs'
import { trainFrames, openFrames } from './hybrid-frames.mjs'
import { saveHead } from './reader-cartridge.mjs'
import { fitRecall } from './hybrid-recall.mjs'
import { same } from './train-task.mjs'

// The word classifier accepts one inside-label per word. Decompose overlapping
// annotations into non-overlapping views of the same encoding. All views keep
// independent labels, so a non-conflicting field is never turned into a negative.
// Training budgets and thresholds count the original distinct examples.
function views(rows) {
  return rows.flatMap((row) => {
    const overlaps = (a, b) => a.start < b.end && b.start < a.end
    if (!row.labels.some((a, i) => row.labels.slice(i + 1).some((b) => overlaps(a, b)))) return [row]
    const groups = []
    for (const label of [...row.labels].sort((a, b) => a.start - b.start || b.end - a.end)) {
      let group = groups.find((g) => !g.some((other) => overlaps(label, other)))
      if (!group) groups.push((group = []))
      group.push(label)
    }
    return groups.map((group) => {
      for (const label of row.labels) {
        if (!group.some((other) => overlaps(label, other))) group.push(label)
      }
      return { ...row, labels: group }
    })
  })
}

// Train only with the actual training partition. Use leave-one-out on few-shot
// tasks and at most 64 fits on larger sets. Totals are micro-averaged.
function supportFor(rows, schema, punctuation) {
  let hits = 0,
    total = 0
  const folds = Math.min(64, rows.length)
  for (let i = 0; i < folds; i++) {
    const subset = rows.filter((_, j) => j % folds !== i)
    const frames = trainFrames(subset, schema, punctuation)
    const predict = openFrames(frames, schema, punctuation)
    for (let j = i; j < rows.length; j += folds) {
      const row = rows[j]
      const { fields } = predict(row.input)
      for (const key of Object.keys(schema)) {
        if (row.output[key] != null) total++
        if (fields[key] != null) {
          total++
          if (same(fields[key], row.output[key])) hits++
        }
      }
    }
  }
  return total ? (2 * hits) / total : 0
}

function needsPunctuation(row) {
  const words = Array.from(segments(row.input, false))
  return row.labels.some(
    (l) => !words.some((w) => w.index === l.start) || !words.some((w) => w.index + w[0].length === l.end)
  )
}

export function fitHybrid({ schema, train }, tier, encode, progress = () => {}) {
  const punctuation = train.some(needsPunctuation)
  const expanded = views(train)
  let count = 0
  for (const row of expanded) {
    const words = Array.from(segments(row.input, punctuation))
    for (const label of row.labels) {
      if (!words.some((w) => w.index === label.start) || !words.some((w) => w.index + w[0].length === label.end))
        throw Error(row.where + '.' + label.key + ' must start and end on word boundaries.')
    }
    count += words.length
    if (count > 768)
      throw Error(
        'Hybrid supports up to 768 training words including overlapping labels. Use fewer examples or choose Reader.'
      )
  }
  const features = new Map()
  for (const [i, row] of train.entries()) {
    progress('encoding', Math.floor((100 * i) / train.length))
    features.set(row.input, encode(row.input))
  }
  progress('fitting', 0)
  const weights = fitProbe(
    schema,
    expanded.map((row) => ({ ...row, encoded: features.get(row.input) })),
    punctuation
  )
  features.clear()
  progress('fitting', 70)
  const rows = train.map((row) => ({
    input: row.input,
    output: row.output,
    spans: Object.fromEntries(row.labels.map((l) => [l.key, [l.start, l.end]]))
  }))
  const support = supportFor(rows, schema, punctuation)
  const frames = support >= 0.75 ? trainFrames(rows, schema, punctuation) : null
  const diverse = Object.keys(schema)
    .map((key) => {
      const values = rows.map((r) => r.output[key]?.trim().toLowerCase()).filter(Boolean)
      return values.length >= 4 && new Set(values).size / values.length >= 0.95 ? '1' : '0'
    })
    .join('')
  const recall = frames ? fitRecall(train, schema) : null
  const hybrid = { samples: train.length, punctuation, support, frames, diverse, recall }
  const bytes = saveHead(tier, schema, weights, hybrid)
  progress('fitting', 100)
  return { bytes, hybrid: { support, usesFrames: !!frames } }
}
