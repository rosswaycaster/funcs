// Shared local fitter for the CLI and browser worker. Fitting receives training
// rows only. Both evaluation passes use the same public API as a consumer.
import { intent, loadIntentBackend } from './semantic.mjs'
import { MANIFEST } from './models.mjs'
import { rejectionKey } from './intent-head.mjs'
import { crc32 } from './utils.mjs'
import { asksAboutAction, dotProduct } from './guard.mjs'

const key = s => s.trim().replace(/\s+/g, ' ').toLowerCase()
const valid = (s, n) => typeof s === 'string' && s.trim() && s.length <= n && !/<\|.*?\|>/.test(s)

export function intentCommands(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 32) throw Error('Supply 1–32 commands.')
  const ids = new Set(), labels = new Set()
  return raw.map(c => {
    const label = typeof c === 'string' ? c : c?.label
    const id = c?.id === undefined ? label : c.id
    if (!valid(label,240) || !valid(id,240) || label !== label.trim() || id !== id.trim() ||
        labels.has(key(label)) || ids.has(key(id)) || c?.disabled)
      throw Error('Use distinct command IDs and labels. Disable commands at runtime.')
    labels.add(key(label))
    ids.add(key(id))
    return { id, label }
  })
}

export function prepareIntent(raw, draft = false) {
  if (raw?.kind !== 'intent' || raw.schema !== undefined || raw.architecture !== undefined)
    throw Error('Use kind "intent" and commands without an extraction schema or architecture.')
  const commands = intentCommands(raw.commands)
  const labels = new Map(commands.map(c => [key(c.label), c.id]))
  const seen = new Map()
  function rows(list, split) {
    if (!Array.isArray(list) || list.length > 4096) throw Error('Supply up to 4096 rows in ' + split)
    return list.map((row, i) => {
      const {input, output, group} = row ?? {}
      const where = split + '[' + i + ']'
      if (typeof input !== 'string' || !(draft && output === undefined || output === null || commands.some(c => c.id === output)) ||
          (group !== undefined && (output !== null || !valid(group, 120))))
        throw Error(where + ' needs input text and a command ID or null. Only null can have a group.')
      if (!draft) {
        if (!valid(input,500)) throw Error(where + ' needs 1–500 characters of plain text.')
        const k = key(input)
        if (seen.has(k)) throw Error(where + ' duplicates ' + seen.get(k))
        if (labels.has(k) && labels.get(k) !== output) throw Error(where + ' conflicts with a command label.')
        seen.set(k, where)
      }
      return { input, output, ...(group ? { group } : {}), ...(!draft ? { where } : {}) }
    })
  }
  let train = rows(raw.examples, 'examples'), test = rows(raw.test === undefined ? [] : raw.test, 'test')
  if (raw.test === undefined) {
    // Inputs are often ordered by command. Keep at least one example of each.
    const hold = new Set()
    for (const group of Object.values(Object.groupBy(train, r => JSON.stringify([r.output,r.group])))) {
      for (const row of group.slice(Math.max(1, Math.floor(group.length * .8)))) hold.add(row)
    }
    test = train.filter(r => hold.has(r))
    train = train.filter(r => !hold.has(r))
  }
  if (draft) return { kind: 'intent', commands, examples:train, test }
  for (const c of commands) if (!train.some(r => r.output === c.id)) throw Error('Add training examples for ' + c.label)
  return { architecture:'intent', commands, train, test, augmented:0 }
}

// Solve (XᵀX + λI)W = XᵀY by Cholesky factorization. Only accumulate the
// lower triangle and one column per class. No example vectors are exported.
export function fitIntent(commands, train, embed, progress = () => {}) {
  const classes = commands.map(c => ({ ...c, texts:[c.label] }))
  const rejects = new Map()
  for (const {input,output,group} of train) {
    if (output !== null) classes.find(c => c.id === output).texts.push(input)
    else {
      const name = key(group ?? '')
      if (!rejects.has(name)) rejects.set(name, { texts:group ? [group] : [] })
      rejects.get(name).texts.push(input)
    }
  }
  if (rejects.size > 32) throw Error('Use up to 32 rejection groups.')
  const n = Math.min(...classes.map(c => c.texts.length-1))
  // Conservative cutoffs from missing-command validation on CLINC150.
  const threshold = n >= 32 ? .36 : n >= 16 ? .402 : n >= 8 ? .435 : n >= 4 ? .488 : .528
  // With several competing rejection classes the top two scores tend to
  // be closer. Only relax the cutoff with substantial negative coverage.
  const negatives = train.filter(r => r.output === null).map(r => rejectionKey(r.input))
  const coverage = n >= 16 && negatives.length >= 32
    ? Math.min(rejects.size / 8, negatives.length / 64, 1) : 0
  const cut = threshold * (1 - .22 * coverage)
  classes.push(...rejects.values())
  // Above 32 examples per class, keep the penalty proportional to sample
  // count. Otherwise larger fits amplify noisy directions and depress recall.
  const penalty = Math.max(1, train.length / (32 * classes.length))
  const L = Array.from({length:384}, (_,i) => new Float64Array(i+1))
  let done = 0
  const steps = classes.reduce((a,c) => a+c.texts.length,0)
  const rhs = classes.map(c => {
    const v = new Float64Array(384)
    for (const text of c.texts) {
      const x = embed(text)
      for (let i=0; i<384; i++) {
        v[i] += x[i]
        for (let j=0; j<=i; j++) L[i][j] += x[i]*x[j]
      }
      progress('encoding', Math.floor(100*++done/steps))
    }
    return v
  })
  progress('fitting')
  for (let i=0; i<384; i++) {
    for (let j=0; j<=i; j++) {
      const sum = L[i][j] - dotProduct(L[i],L[j],j)
      L[i][j] = i === j ? Math.sqrt(penalty + sum) : sum / L[j][j]
    }
  }
  const meta = new TextEncoder().encode(JSON.stringify({
    // A support topic may be explicitly taught via how-to questions.
    negatives,
    questions: classes.slice(0, commands.length).map(c => c.texts.slice(1).filter(asksAboutAction).length >= Math.max(2, (c.texts.length-1) * .08)),
    commands: commands.map(c => [c.id,c.label]), encoder: MANIFEST.models.intent.sha256,
    cut, samples:train.length, count:classes.length
  }))
  const bytes = new Uint8Array(12 + meta.length + classes.length*384*4)
  const view = new DataView(bytes.buffer)
  bytes.set([70,73,78,49])
  view.setUint32(4,meta.length,true)
  bytes.set(meta,8)
  let p = 8 + meta.length
  for (const v of rhs) {
    for (let i=0; i<384; i++) v[i] = (v[i] - dotProduct(L[i],v,i)) / L[i][i]
    for (let i=383; i>=0; i--) {
      for (let j=i+1; j<384; j++) v[i] -= L[j][i]*v[j]
      v[i] /= L[i][i]
    }
    const norm = Math.sqrt(dotProduct(v,v))
    if (!(norm > 0)) throw Error('Use more varied examples.')
    for (const x of v) {
      view.setFloat32(p,x/norm,true)
      p += 4
    }
  }
  view.setUint32(p,crc32(bytes.subarray(0,p)),true)
  return bytes
}

async function evaluate(palette, {commands,test}, stage, progress, prediction) {
  const counts = () => ({ correct:0, expected:0, returned:0 })
  const totals = counts(), errors = []
  const byCommand = Object.fromEntries(commands.map(c => [c.id, counts()]))
  let unsupported = 0, falseMatches = 0
  progress(stage)
  for (const [i,{input, output, where}] of test.entries()) {
    const result = await palette.run(input)
    const actual = result.status === 'resolved' ? result.id : null
    if (output === null) {
      unsupported++
      if (actual !== null) falseMatches++
    } else {
      totals.expected++
      byCommand[output].expected++
    }
    if (actual !== null) {
      totals.returned++
      byCommand[actual].returned++
      if (actual === output) {
        totals.correct++
        byCommand[actual].correct++
      }
    }
    if (actual !== output) errors.push({
      row: where, expected:output, actual, kind: actual === null ? 'missing' : output === null ? 'extra' : 'wrong'
    })
    prediction?.(where, actual)
    progress(stage,Math.floor(100*(i+1)/test.length))
  }
  for (const c of [totals,...Object.values(byCommand)]) {
    c.precision = c.returned ? c.correct/c.returned : null
    c.recall = c.expected ? c.correct/c.expected : null
  }
  return { ...totals, unsupported, falseMatches, falseMatchRate:unsupported ? falseMatches/unsupported : null, byCommand, errors }
}

export async function trainIntent(task, progress, prediction) {
  progress('loading')
  const { engine } = await loadIntentBackend({ onProgress: e => progress('loading',e.percent) })
  const bytes = fitIntent(task.commands,task.train,t => engine.embed(t),progress)
  const before = await intent.create(task.commands)
  let base
  try {
    base = await evaluate(before,task,'base',progress)
  } finally {
    before.dispose()
  }
  const model = await intent.create(task.commands,{ cartridge:bytes })
  try {
    const trained = await evaluate(model,task,'trained',progress,prediction)
    return { bytes, base, trained, run:model.run, dispose:model.dispose }
  } catch (error) {
    model.dispose()
    throw error
  }
}
