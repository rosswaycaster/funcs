import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { registerHooks } from 'node:module'
import { configure } from '../../dist/index.mjs'
import { prepareIntent } from '../../dist/train-intent.mjs'
import { intentExample } from '../../dist/intent-example.mjs'
import { selectExamples, trainTier } from '../../dist/train.mjs'
import { compactSchema, prepareTask, textId } from '../../dist/train-task.mjs'

const tiers = ['light', 'standard', 'pro']
const architectures = ['classic', 'reader', 'hybrid', 'compact']
const usage = `Train an extraction or intent cartridge locally with Node.js 24+.

  funcs train init [task.json]             Create an editable working example
  funcs train init calls.json --intent     Create a command matching task
  funcs train task.json                    Train Intent for commands or Light for fields
  funcs train task.json --tier all         Train Light, Standard and Pro

  --tier light|standard|pro|all|intent     Auto-selects Intent for commands
  --out <directory>                        New folder, default <task>.trained
  --model-dir <directory>                  Read downloaded weights and vocabulary offline
  --augment                                Mix values between training examples
  --json                                   Print a machine-readable report

Intent tasks use kind "intent", commands and { input, output } rows.
Use a command ID for output or null to teach a rejection.
Without test, reserve the last 20% per class, keeping at least one for training.
For extraction supply a schema, examples of { input, output } and an optional test array.
Without a test set, the last 20% of examples are reserved for evaluation.
Use JSON or a trusted .ts/.mjs default export. Modules execute locally.`

function moduleSource(schema, models, cartridges) {
  return `// Keep this file next to the generated cartridges.
export const schema = ${JSON.stringify(schema, null, 2)}
const files = new Map([
${models.map(t => "  ['" + t + "', new URL('./" + cartridges[t].file + "', import.meta.url)]").join(',\n')}
])
export function options(tier = '${models[0]}') {
  if (!files.has(tier)) throw Error('Available tiers: ${models.join(', ')}')
  return { tier, cartridge: files.get(tier) }
}
`
}

const percent = n => n === null ? 'n/a' : (n * 100).toFixed(1) + '%'
const summary = result => percent(result.precision) + ' precision, ' + percent(result.recall) + ' recall'

async function runTier(task, tier, log) {
  const { train, test } = task
  log(tier + ' · Loading model and encoding ' + train.length + ' examples…')
  const { bytes, base, trained, hybrid, dispose } = await trainTier(task, tier, (stage, percent) => {
    if (test.length && stage === 'base' && percent == null) log(tier + ' · Checking base and trained models on ' + test.length + ' held-out examples…')
  })
  dispose()
  if (test.length) {
    log('  Base         ' + summary(base))
    log('  + cartridge  ' + summary(trained) + ' (' + bytes.length + ' bytes)')
    if (tier === 'intent') log(trained.unsupported
      ? '  False matches on unsupported requests  ' + trained.falseMatches + '/' + trained.unsupported
      : '  Add unsupported test requests with output null to check false matches.')
  } else log('  Cartridge    ' + bytes.length + ' bytes')
  if (hybrid) log('  Hybrid       ' + (hybrid.usesFrames ? 'Learned patterns and neural spans' : 'Neural spans only'))
  if (test.length && 'unseenExpected' in trained) {
    log('  Unseen recall  ' + percent(trained.unseenRecall) + ' (' + trained.unseenCorrect + '/' + trained.unseenExpected + ' values absent from all training inputs)')
    for (const [key, field] of Object.entries(trained.byField)) {
      log('    ' + key + ' · ' + summary(field) + ' · unseen ' + field.unseenCorrect + '/' + field.unseenExpected)
    }
  }
  for (const err of trained.errors.slice(0, 5)) log('  ' + err.row + (err.field ? '.' + err.field : ' → ' + (err.actual ?? 'no match')) + ' · ' + err.kind)
  if (trained.errors.length > 5) log('  See report.json for all ' + trained.errors.length + ' errors.')
  return { bytes, metrics: { bytes: bytes.length, base, trained, ...(hybrid ? { hybrid } : {}) } }
}

async function select(file, values) {
  if (path.extname(file) !== '.json') throw Error('Use a .json file with schema and inputs.')
  if (!tiers.includes(values.tier)) throw Error('Select examples with one tier. Choose light, standard or pro.')
  if (values.augment || (values.architecture !== undefined && values.architecture !== 'compact'))
    throw Error('Selection uses Compact without --augment.')
  const out = path.resolve(values.out ?? file.slice(0, -5) + '.selected.json')
  if (path.extname(out) !== '.json') throw Error('Use --out task.json for an editable selection file.')
  if (await fs.stat(out).catch(err => { if (err.code !== 'ENOENT') throw err }))
    throw Error(out + ' already exists. Choose a new file with --out.')
  const pool = await readTask(file, '.json')
  const schema = compactSchema(pool?.schema)
  if (pool.examples !== undefined || !Array.isArray(pool.inputs) || pool.inputs.some(v => typeof v !== 'string' || !v.trim()))
    throw Error('Provide unlabeled strings in inputs. Keep labeled rows separate from the selection pool.')
  const ids = new Set(pool.inputs.map(textId))
  const count = values.count ?? '16'
  if (!['16','32'].includes(count)) throw Error('Use --count 16 or --count 32.')
  if (ids.size < Number(count)) throw Error('Supply at least ' + count + ' distinct inputs or train a smaller labeled task directly.')
  // Never pass held-out data to the selector, even when it is in the same file.
  const { test = [] } = pool
  if (!Array.isArray(test) || test.length > 256) throw Error('Use a test array of up to 256 examples.')
  for (const [index, row] of test.entries()) {
    if (typeof row?.input !== 'string' || !row.input.trim() || !row.output || typeof row.output !== 'object' || Array.isArray(row.output))
      throw Error('test[' + index + '] needs input text and output fields.')
    if (ids.has(textId(row.input))) throw Error('test[' + index + '] duplicates a selection input. Keep test messages separate.')
  }
  const tier = values.tier
  const selected = await selectExamples({ schema, inputs: pool.inputs, count: Number(count), tier })
  const examples = selected.map(input => ({ input, output: null }))
  const task = { architecture: 'compact', schema, examples, test }
  await fs.mkdir(path.dirname(out), { recursive: true })
  await fs.writeFile(out, JSON.stringify(task, null, 2) + '\n', { flag: 'wx' })
  if (values.json) return console.log(JSON.stringify({
    out, architecture: task.architecture, tier, distinctInputs: ids.size, selectedRows: examples.length, testRows: test.length
  }))
  console.log('Selected ' + examples.length + ' messages for review in ' + out)
  console.log('Replace each null output with exact field values or {} for a negative example.')
  console.log('After review run funcs train ' + JSON.stringify(out) + ' --tier ' + tier)
}

async function readTask(file, ext) {
  if (ext === '.json') return JSON.parse(await fs.readFile(file, 'utf8'))
  const entry = pathToFileURL(await fs.realpath(file))
  // A .ts task always uses a default export, even inside a CommonJS project.
  const hooks = ext === '.ts' && registerHooks({
    load(url, context, nextLoad) {
      return nextLoad(url, url === entry.href ? { ...context, format: 'module-typescript' } : context)
    }
  })
  try {
    return (await import(entry)).default
  } finally {
    if (hooks) hooks.deregister()
  }
}

// The packed CLI reuses fitting modules from the downloaded runtime
// kit. Only accept build-pinned files. Resolve their dependencies against this
// package and hand Node the verified buffer itself to avoid a second disk read.
async function withTrainer(values, run) {
  const manifest = import.meta.funcsKit
  const dir = values['model-dir']
  if (!manifest) return run()
  if (!dir) throw Error('Unzip the matching Trainer kit and pass --model-dir /path/to/assets.')
  const root = new URL('../../dist/', import.meta.url)
  const files = new Map(Object.keys(manifest).map(name => [new URL(name, root).href, name]))
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('./') && context.parentURL?.startsWith(root.href)) {
        const url = new URL(specifier, context.parentURL).href
        if (files.has(url)) return { url, shortCircuit: true }
      }
      return next(specifier, context)
    },
    load(url, context, next) {
      const file = files.get(url)
      if (!file) return next(url, context)
      const source = readFileSync(path.resolve(dir, '../dist', file))
      if (createHash('sha256').update(source).digest('base64') !== manifest[file])
        throw Error('Use the matching Trainer runtime ZIP. Checksum mismatch for ' + file)
      return { source, format: 'module', shortCircuit: true }
    }
  })
  try {
    return await run()
  } finally {
    hooks.deregister()
  }
}

export async function train(args) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    intent: { type: 'boolean' }, tier: { type: 'string' }, out: { type: 'string' }, 'model-dir': { type: 'string' },
    architecture: {type:'string'}, count: {type:'string'}, augment: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }
  } })
  if (values.help || !positionals.length) return console.log(usage)
  const [file, target] = positionals
  const requestedTier = values.tier
  values.tier ??= 'light'
  if (values.intent && file !== 'init') throw Error('Use --intent with train init. Training reads kind from the task.')
  if ((values.intent || requestedTier === 'intent') && (values.architecture || values.augment || (requestedTier && requestedTier !== 'intent')))
    throw Error('Intent uses its own model. Omit extraction options.')
  const extensions = ['.json', '.ts', '.mjs']
  if (values['model-dir']) configure({ modelDir: path.resolve(values['model-dir']) })
  if (file === 'select') {
    if (positionals.length !== 2) throw Error('Use funcs train select pool.json [--count 16|32] [--out task.json]')
    return withTrainer(values, () => select(target, values))
  }
  if (values.count !== undefined) throw Error('Use --count only with funcs train select.')
  if (file === 'init') {
    const dest = target ?? 'task.json'
    if (positionals.length > 2 || !extensions.includes(path.extname(dest))) throw Error('Use funcs train init [task.json|task.ts|task.mjs]')
    const architecture = values.architecture ?? 'classic'
    if (!architectures.includes(architecture)) throw Error(usage)
    const strings = architecture === 'hybrid' || architecture === 'compact'
    let starter = await fs.readFile(new URL(strings ? '../train/hybrid.json' : '../train/starter.json', import.meta.url), 'utf8')
    if (architecture !== 'classic') starter = JSON.stringify({...JSON.parse(starter), architecture}, null, 2) + '\n'
    if (values.intent || requestedTier === 'intent') starter = JSON.stringify(intentExample, null, 2) + '\n'
    const content = dest.endsWith('.json') ? starter : 'export default ' + starter
    await fs.writeFile(dest, content, { flag: 'wx' })
    console.log('Created ' + dest + '. Edit it or try: funcs train ' + JSON.stringify(dest))
    return
  }
  if (positionals.length !== 1) throw Error(usage)
  const ext = path.extname(file)
  if (!extensions.includes(ext)) throw Error('Use a .json, .ts or .mjs task')
  const name = path.basename(file, ext).replace(/\.funcs$/, '').replace(/[^a-z0-9_-]+/gi, '-') || 'task'
  const raw = await readTask(file, ext)
  const isIntent = raw?.kind === 'intent'
  if (isIntent && (values.architecture || values.augment || (requestedTier && requestedTier !== 'intent')))
    throw Error('Intent uses its own model. Omit extraction options.')
  const models = isIntent ? ['intent'] : values.tier === 'all' ? tiers : [values.tier]
  if (!isIntent && !models.every(t => tiers.includes(t))) throw Error(usage)
  const task = isIntent ? prepareIntent(raw) : prepareTask(raw, values.augment, values.architecture)
  const out = path.resolve(values.out ?? file.slice(0, -ext.length).replace(/\.funcs$/, '') + '.trained')
  const log = values.json ? console.error : console.log
  if (await fs.stat(out).catch(err => { if (err.code !== 'ENOENT') throw err })) {
    throw Error(out + ' already exists. Choose a new directory with --out.')
  }
  const report = { architecture: task.architecture, trainingRows: task.train.length - task.augmented, augmentedRows: task.augmented, testRows: task.test.length,
    split: !task.test.length ? 'none' : raw.test === undefined ? (isIntent ? 'per class' : 'last 20%') : 'explicit', models: {} }
  if (report.testRows) log('Holding out ' + report.testRows + ' examples (' + report.split + '). Small test sets give rough estimates.')
  else log('Training on all labeled examples. Supply a separate test array to measure accuracy.')
  if (values.augment) log('Generated ' + task.augmented + ' local variations from the training split.')
  const outputs = new Map()
  // Custom tasks can share a name with a bundled demo, e.g. invoice.json.
  // Give verify the checksums of this run, independent of the demo catalog.
  const cartridges = {}
  for (const tier of models) {
    const fit = () => runTier(task, tier, log)
    const { bytes, metrics } = await (isIntent || task.architecture === 'classic' ? fit() : withTrainer(values, fit))
    report.models[tier] = metrics
    const file = tier + '-' + name + '.func'
    cartridges[tier] = { name, base: tier, file, rawBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    outputs.set(file, bytes)
  }
  outputs.set('models.manifest.json', JSON.stringify({ cartridges }, null, 2) + '\n')
  outputs.set('report.json', JSON.stringify(report, null, 2) + '\n')
  const files = Object.fromEntries(models.map(tier => [tier, cartridges[tier].file]))
  if (task.architecture === 'classic') outputs.set(name + '.mobile.json', JSON.stringify({ schema: task.schema, files }, null, 2) + '\n')
  if (isIntent) {
    outputs.set(name + '.mobile.json', JSON.stringify({ commands: task.commands, files }, null, 2) + '\n')
    outputs.set('task.mjs', `export const commands = ${JSON.stringify(task.commands,null,2)}
export function options() { return { cartridge: new URL('./${files.intent}', import.meta.url) } }
`)
    outputs.set('task.d.mts', `export declare const commands: ${JSON.stringify(task.commands)}
export declare function options(): { cartridge: URL }
`)
  } else {
    outputs.set('task.mjs', moduleSource(task.schema, models, cartridges))
    outputs.set('task.d.mts', `export declare const schema: ${JSON.stringify(task.schema)}
type Tier = ${models.map(t => JSON.stringify(t)).join(' | ')}
export declare function options(tier?: Tier): { tier: Tier, cartridge: URL }
`)
  }
  await fs.mkdir(path.dirname(out), { recursive: true })
  const temp = await fs.mkdtemp(out + '.tmp-')
  try {
    for (const [name, data] of outputs) await fs.writeFile(path.join(temp, name), data)
    await fs.rename(temp, out)
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
  if (values.json) return console.log(JSON.stringify({ out, ...report }))
  console.log('\nSaved ' + out)
  if (outputs.has(name + '.mobile.json')) {
    console.log('For mobile, run npx funcs-mobile setup --task ' + JSON.stringify(out) + ' in your app folder.\n')
  }
  const pkg = JSON.parse(await fs.readFile(new URL('../../package.json', import.meta.url), 'utf8'))
  if (isIntent) {
    const entry = './' + path.relative('.', path.join(out, 'task.mjs')).split(path.sep).join('/')
    return console.log(`import { intent } from '${pkg.name}'
import { commands, options } from ${JSON.stringify(entry)}
const result = await intent('Your request here', commands, options())
console.log(result.status, result.id)`)
  }
  if (task.architecture !== 'classic') {
    const assets = task.architecture === 'compact' ? 'compact-v1' : 'reader-v1'
    log('Use this preview build and the matching ' + assets + ' assets to load these files.')
  }
  console.log("import { extract } from '" + pkg.name + "'")
  console.log('import { schema, options } from ' + JSON.stringify('./' + path.relative('.', path.join(out, 'task.mjs')).split(path.sep).join('/')))
  console.log("const model = await extract.create(schema, options('" + models[0] + "'))")
  console.log('const result = await model.run(text)')
}
