import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { registerHooks } from 'node:module'
import { configure } from '../../dist/index.mjs'
import { prepareIntent } from '../../dist/train-intent.mjs'
import { intentExample } from '../../dist/intent-example.mjs'
import { trainTier } from '../../dist/train.mjs'
import { prepareTask } from '../../dist/train-task.mjs'

const tiers = ['light', 'standard', 'pro']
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
  const { bytes, base, trained, dispose } = await trainTier(task, tier, (stage, percent) => {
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
  for (const err of trained.errors.slice(0, 5)) log('  ' + err.row + (err.field ? '.' + err.field : ' → ' + (err.actual ?? 'no match')) + ' · ' + err.kind)
  if (trained.errors.length > 5) log('  See report.json for all ' + trained.errors.length + ' errors.')
  return { bytes, metrics: { bytes: bytes.length, base, trained } }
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

export async function train(args) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    intent: { type: 'boolean' }, tier: { type: 'string' }, out: { type: 'string' }, 'model-dir': { type: 'string' },
    augment: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }
  } })
  if (values.help || !positionals.length) return console.log(usage)
  const [file, target] = positionals
  const requestedTier = values.tier
  values.tier ??= 'light'
  if (values.intent && file !== 'init') throw Error('Use --intent with train init. Training reads kind from the task.')
  if ((values.intent || requestedTier === 'intent') && (values.augment || (requestedTier && requestedTier !== 'intent')))
    throw Error('Intent uses its own model. Omit extraction options.')
  const extensions = ['.json', '.ts', '.mjs']
  if (values['model-dir']) configure({ modelDir: path.resolve(values['model-dir']) })
  if (file === 'init') {
    const dest = target ?? 'task.json'
    if (positionals.length > 2 || !extensions.includes(path.extname(dest))) throw Error('Use funcs train init [task.json|task.ts|task.mjs]')
    let starter = await fs.readFile(new URL('../train/starter.json', import.meta.url), 'utf8')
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
  if (!isIntent && raw?.architecture != null && raw.architecture !== 'classic') throw Error('Unsupported extraction task architecture.')
  if (isIntent && (values.augment || (requestedTier && requestedTier !== 'intent')))
    throw Error('Intent uses its own model. Omit extraction options.')
  const models = isIntent ? ['intent'] : values.tier === 'all' ? tiers : [values.tier]
  if (!isIntent && !models.every(t => tiers.includes(t))) throw Error(usage)
  const task = isIntent ? prepareIntent(raw) : prepareTask(raw, values.augment)
  const out = path.resolve(values.out ?? file.slice(0, -ext.length).replace(/\.funcs$/, '') + '.trained')
  const log = values.json ? console.error : console.log
  if (await fs.stat(out).catch(err => { if (err.code !== 'ENOENT') throw err })) {
    throw Error(out + ' already exists. Choose a new directory with --out.')
  }
  const report = { architecture: isIntent ? 'intent' : 'classic', trainingRows: task.train.length - task.augmented, augmentedRows: task.augmented, testRows: task.test.length,
    split: !task.test.length ? 'none' : raw.test === undefined ? (isIntent ? 'per class' : 'last 20%') : 'explicit', models: {} }
  if (report.testRows) log('Holding out ' + report.testRows + ' examples (' + report.split + '). Small test sets give rough estimates.')
  else log('Training on all labeled examples. Supply a separate test array to measure accuracy.')
  if (values.augment) log('Generated ' + task.augmented + ' local variations from the training split.')
  const outputs = new Map()
  // Custom tasks can share a name with a bundled demo, e.g. invoice.json.
  // Give verify the checksums of this run, independent of the demo catalog.
  const cartridges = {}
  for (const tier of models) {
    const { bytes, metrics } = await runTier(task, tier, log)
    report.models[tier] = metrics
    const file = tier + '-' + name + '.func'
    cartridges[tier] = { name, base: tier, file, rawBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    outputs.set(file, bytes)
  }
  outputs.set('models.manifest.json', JSON.stringify({ cartridges }, null, 2) + '\n')
  outputs.set('report.json', JSON.stringify(report, null, 2) + '\n')
  const files = Object.fromEntries(models.map(tier => [tier, cartridges[tier].file]))
  const definition = isIntent ? { commands: task.commands } : { schema: task.schema }
  outputs.set(name + '.mobile.json', JSON.stringify({ ...definition, files }, null, 2) + '\n')
  if (isIntent) {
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
  console.log('Run this in your mobile app folder\nnpx funcs-mobile setup --task ' + JSON.stringify(out) + '\n')
  const pkg = JSON.parse(await fs.readFile(new URL('../../package.json', import.meta.url), 'utf8'))
  if (isIntent) {
    const entry = './' + path.relative('.', path.join(out, 'task.mjs')).split(path.sep).join('/')
    return console.log(`import { intent } from '${pkg.name}'
import { commands, options } from ${JSON.stringify(entry)}
const result = await intent('Your request here', commands, options())
console.log(result.status, result.id)`)
  }
  console.log("import { extract } from '" + pkg.name + "'")
  console.log('import { schema, options } from ' + JSON.stringify('./' + path.relative('.', path.join(out, 'task.mjs')).split(path.sep).join('/')))
  console.log("const model = await extract.create(schema, options('" + models[0] + "'))")
  console.log('const result = await model.run(text)')
}
