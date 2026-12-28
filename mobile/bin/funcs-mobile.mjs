#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { crc32 } from 'node:zlib'
import { readIntentHead } from '../dist/intent-head.mjs'

const help = `Run from your React Native app directory with Node.js 22 or later.

  npx funcs-mobile setup                       Install Light and intent
  npx funcs-mobile setup --demo                Add the coffee demo to the default setup
  npx funcs-mobile setup light                 Install only the Light extractor
  npx funcs-mobile setup pro intent            Install Pro and intent
  npx funcs-mobile setup pro --cartridge invoice  Bundle a prebuilt invoice task
  npx funcs-mobile setup --task hikes.trained  Import a trained task and its models
  npx funcs-mobile setup --task calls.mobile.json  Import browser Trainer downloads
  npx funcs-mobile verify [directory]          Check installed files offline

Choose light, standard, pro, intent or all. Intent includes editor.func.
  --demo        Include the built-in coffee task. Requires Light. Omit --task.
  --task PATH   Import fields or commands from a funcs train folder or a
                .mobile.json Trainer download. Select tiers to limit extraction.
  --cartridge NAME  Include booking, invoice, support, editor or commerce.
  --source DIR  Use a local directory of model files without network requests.
  --out DIR     Write to this directory instead of ./funcs.

Existing matching files are reused. Run pod install on iOS and rebuild the
native app after adding models or cartridges.`

const manifest = JSON.parse(await readFile(new URL('../models.manifest.json', import.meta.url), 'utf8'))
const tiers = Object.keys(manifest.models)
const dimensions = { light: 256, standard: 384, pro: 512 }
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const record = value => !!value && typeof value === 'object' && !Array.isArray(value)

async function statIfPresent(path) {
  try { return await lstat(path) } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
}

async function localFile(dir, file, limit = Infinity) {
  const path = join(dir, file)
  const stat = await statIfPresent(path)
  if (!stat) throw Error('Missing ' + path)
  if (!stat.isFile()) throw Error('Expected a regular file at ' + path + '. Symlinks are not supported.')
  if (stat.size > limit) throw Error(file + ' exceeds ' + limit + ' bytes.')
  return readFile(path)
}

function checked(entry, bytes) {
  if (bytes.length !== entry.rawBytes || digest(bytes) !== entry.sha256) {
    throw Error('Size or SHA-256 mismatch for ' + entry.file)
  }
  return bytes
}

async function download(entry, url) {
  // A slow connection can take several minutes. Switch mirrors on a stalled
  // read, without timing out an active transfer or trusting Content-Length.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(Error('No download progress for 60 seconds')), 60000)
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw Error('HTTP ' + response.status)
    }
    const bytes = Buffer.alloc(entry.rawBytes)
    let offset = 0
    let next = 25
    for await (const chunk of response.body) {
      timer.refresh()
      if (offset + chunk.length > bytes.length) throw Error('Download exceeds the expected size')
      bytes.set(chunk, offset)
      offset += chunk.length
      if (bytes.length >= 5_000_000 && offset < bytes.length && offset * 100 >= next * bytes.length) {
        const percent = Math.floor(offset * 100 / bytes.length)
        console.log(entry.file + ' ' + percent + '%')
        next = percent + 25
      }
    }
    return checked(entry, bytes.subarray(0, offset))
  } finally {
    clearTimeout(timer)
  }
}

async function modelBytes(entry, source) {
  if (source) return checked(entry, await localFile(source, entry.file))
  const errors = []
  const mirrors = entry.base && entry.file.startsWith(entry.base + '-') ? manifest.cartridgeMirrors : manifest.mirrors
  for (const mirror of mirrors) {
    const url = new URL(entry.file, mirror)
    try {
      const bytes = await download(entry, url)
      console.log('Verified ' + entry.file)
      return bytes
    } catch (err) {
      const message = err.cause?.message ?? err.message
      errors.push(url.hostname + ' ' + message)
      if (errors.length < mirrors.length) console.warn('Retrying ' + entry.file + ' on the next mirror.')
    }
  }
  throw Error('Could not download ' + entry.file + ' (' + errors.join(', ') +
    '). Retry or use --source with a local copy of the models.')
}

function assets(selected) {
  const entries = new Set()
  for (const tier of selected) {
    const model = manifest.models[tier]
    entries.add(model)
    entries.add(manifest.vocabs[model.vocab])
    if (tier === 'intent') entries.add(manifest.cartridges.editor)
  }
  return entries
}

function checkCartridge(bytes, tier, schema, file) {
  // Only the original extraction adapter format runs on the native engine.
  if (bytes.length < 64 || bytes.length > 256000 || bytes.toString('latin1', 0, 4) !== 'PLTC' ||
      bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(12) !== dimensions[tier] ||
      bytes.readUInt32LE(24) !== Object.keys(schema).length ||
      crc32(bytes.subarray(64)) !== bytes.readUInt32LE(32)) {
    throw Error('Invalid cartridge ' + file + '. Use the original schema and a cartridge trained for ' + tier + '.')
  }
}

// The trained command list is part of the Cartridge. Keep the exact order
// because callers can disable commands by index.
function checkIntent(bytes, file, commands) {
  const original = readIntentHead(bytes, manifest.models.intent.sha256).info.commands
  if (commands !== undefined && (!Array.isArray(commands) || commands.length !== original.length ||
      original.some(({ id, label }, i) => commands[i]?.id !== id || commands[i]?.label !== label ||
        Object.keys(commands[i]).length !== 2))) {
    throw Error('Mismatched commands in ' + file + '. Use the original command IDs and labels.')
  }
  return original
}

function isCommandTask(task, file, legacy = false) {
  if (!record(task?.files) || !Object.keys(task.files).length) throw Error('Invalid task ' + file)
  if (Object.hasOwn(task.files, 'intent')) {
    if (Object.keys(task.files).length !== 1 || (!legacy && !Array.isArray(task.commands)) || 'schema' in task) {
      throw Error('Expected a single intent Cartridge and its commands in ' + file)
    }
    return true
  }
  if ('commands' in task || !record(task.schema) || !Object.keys(task.schema).length || Object.keys(task.schema).length > 20) {
    throw Error('Expected a schema with 1 to 20 fields in ' + file)
  }
  return false
}

// FIN1 allows 256 KiB followed by a four-byte checksum.
const cartridgeLimit = tier => tier === 'intent' ? 256 * 1024 + 4 : 256000

async function legacyTask(dir, cartridges) {
  const files = Object.fromEntries(Object.entries(cartridges).map(([tier, entry]) => [tier, entry?.file]))
  // For 0.2.0 we can recover the commands from the verified Cartridge.
  if (Object.hasOwn(files, 'intent')) return { files }
  // v0.1.1 emits JSON inside a JavaScript module. Never evaluate the module.
  const text = (await localFile(dir, 'task.mjs')).toString()
  const match = /^export const schema = (\{[\s\S]*?\})\r?\nconst files = new Map\(\[/m.exec(text)
  if (!match) throw Error('Expected a generated task.mjs. Run funcs train again in a new directory.')
  return { schema: JSON.parse(match[1]), files }
}

async function taskFiles(input, selected) {
  // Browser downloads contain one cartridge. Also accept a separate schema
  // with sibling files. Verify the header, dimensions and payload CRC for both.
  const browser = input.endsWith('.mobile.json')
  const dir = browser ? dirname(input) : input
  const cartridges = browser ? null : JSON.parse(await localFile(dir, 'models.manifest.json')).cartridges
  if (!browser && (!record(cartridges) || !Object.keys(cartridges).length)) throw Error('Expected a funcs train output folder.')
  const name = browser ? basename(input, '.mobile.json') : Object.values(cartridges)[0]?.name
  if (typeof name !== 'string' || !/^[\w-]+$/.test(name)) throw Error('Invalid trained task name.')
  const taskFile = name + '.mobile.json'
  const legacy = !browser && !(await statIfPresent(join(dir, taskFile)))
  const task = legacy ? await legacyTask(dir, cartridges) : JSON.parse(await localFile(dir, taskFile, 2_000_000))
  const intent = isCommandTask(task, taskFile, legacy)
  if (cartridges && intent !== Object.hasOwn(cartridges, 'intent')) throw Error('Mismatched task in ' + dir)
  if (!selected.size) for (const tier of Object.keys(task.files)) selected.add(tier)
  const output = new Map()
  const files = {}
  for (const [tier, filename] of Object.entries(task.files)) {
    const file = tier + '-' + name + '.func'
    const entry = cartridges?.[tier]
    if ((!intent && !Object.hasOwn(dimensions, tier)) || filename !== file ||
        (cartridges && (entry?.base !== tier || entry.name !== name || entry.file !== file))) {
      throw Error('Invalid model or cartridge filename in ' + dir)
    }
    if (!selected.has(tier)) continue
    let bytes
    if (browser && Object.hasOwn(task, 'cartridgeBase64')) {
      if (Object.keys(task.files).length !== 1 || typeof task.cartridgeBase64 !== 'string') {
        throw Error('Expected one cartridge in ' + taskFile)
      }
      bytes = Buffer.from(task.cartridgeBase64, 'base64')
      if (bytes.toString('base64') !== task.cartridgeBase64) throw Error('Invalid cartridge encoding in ' + taskFile)
    } else {
      bytes = await localFile(dir, file, cartridgeLimit(tier))
    }
    if (cartridges) checked(entry, bytes)
    if (intent) task.commands = checkIntent(bytes, file, task.commands)
    else checkCartridge(bytes, tier, task.schema, file)
    files[tier] = file
    output.set(file, bytes)
  }
  if (!output.size) throw Error('No matching cartridge. Choose ' + Object.keys(task.files).join(' or ') + '.')
  const installed = intent ? { commands: task.commands, files } : { schema: task.schema, files }
  output.set(taskFile, Buffer.from(JSON.stringify(installed, null, 2) + '\n'))
  return { output, taskFile, tier: Object.keys(files)[0] }
}

async function setup(dir, models, { source, task, demo, cartridge }) {
  for (const name of models) {
    if (name !== 'all' && !tiers.includes(name)) throw Error('Choose light, standard, pro, intent or all.')
  }
  const selected = new Set(models.includes('all') ? tiers : models)
  if (cartridge) {
    if (task || demo) throw Error('Choose one of --cartridge, --demo or --task.')
    if (!['booking', 'invoice', 'support', 'editor', 'commerce'].includes(cartridge)) {
      throw Error('Choose booking, invoice, support, editor or commerce.')
    }
    if (!selected.size) selected.add(manifest.cartridges[cartridge].base)
  }
  if (demo) {
    if (task) throw Error('Choose either --demo or --task.')
    if (selected.size && !selected.has('light')) throw Error('The coffee demo requires Light. Run npx funcs-mobile setup --demo.')
    task = fileURLToPath(new URL('../example/coffee/', import.meta.url))
  }
  if (!selected.size && (!task || demo)) selected.add('light').add('intent')
  let imported = task ? await taskFiles(task, selected) : null
  const entries = assets(selected)
  if (cartridge) {
    const files = {}
    for (const tier of selected) {
      const entry = manifest.cartridges[tier + '-' + cartridge]
      if (!entry) continue
      if (tier === 'intent') entries.add(manifest.cartridges[cartridge])
      else {
        files[tier] = entry.file
        entries.add(entry)
      }
    }
    if (!Object.keys(files).length) {
      if (!selected.has('intent') || manifest.cartridges[cartridge].base !== 'intent') {
        throw Error('No matching model for ' + cartridge)
      }
    } else {
      const schemas = await import('../dist/schemas.mjs')
      const taskFile = cartridge + '.mobile.json'
      const bytes = Buffer.from(JSON.stringify({ schema: schemas[cartridge], files }, null, 2) + '\n')
      imported = { taskFile, tier: Object.keys(files)[0], output: new Map([[taskFile, bytes]]) }
    }
  }
  const extra = imported?.output ?? new Map()
  const plan = [...entries, ...Array.from(extra, ([file, bytes]) => ({
    file, rawBytes: bytes.length, sha256: digest(bytes)
  }))]
  await mkdir(dir, { recursive: true })
  if (!(await lstat(dir)).isDirectory()) throw Error('Use a directory, not a symlink, at ' + dir)
  const missing = []
  for (const entry of plan) {
    const path = join(dir, entry.file)
    if (!(await statIfPresent(path))) {
      missing.push(entry)
      continue
    }
    const bytes = await localFile(dir, entry.file)
    if (digest(bytes) !== entry.sha256) {
      throw Error('Different file already exists at ' + path + '. Move it aside or choose another --out directory.')
    }
    console.log('Reusing ' + entry.file)
  }
  // Stage the entire set before exposing it to a native build. Hard links
  // install complete files and fail if another process created the target.
  if (missing.length) {
    const stage = await mkdtemp(join(dir, '.setup-'))
    try {
      // The four bases, two vocabularies and editor can download in parallel.
      // Wait for every write before cleaning up an unsuccessful install.
      const results = await Promise.allSettled(missing.map(async entry => {
        console.log('Installing ' + entry.file)
        const bytes = extra.get(entry.file) ?? await modelBytes(entry, source)
        await writeFile(join(stage, entry.file), bytes, { flag: 'wx' })
      }))
      const failed = results.find(result => result.status === 'rejected')
      if (failed) throw failed.reason
      for (const entry of missing) {
        try {
          await link(join(stage, entry.file), join(dir, entry.file))
        } catch (err) {
          if (err.code !== 'EEXIST') throw err
          // A concurrent installer may already have linked the same file.
          checked(entry, await localFile(dir, entry.file))
        }
      }
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  }
  console.log('Ready in ' + dir + ' (' + [...selected].join(', ') + ').')
  if (imported?.tier === 'intent') {
    console.log("Use await intent.create('" + imported.taskFile + "')")
  } else if (imported) {
    console.log("Use await extract.create('" + imported.taskFile + "', { tier: '" + imported.tier + "' })")
  }
  console.log('On iOS run pod install in ios/. Rebuild your native app to include the files.')
}

async function verify(dir) {
  if (!(await statIfPresent(dir))?.isDirectory()) throw Error('No model directory at ' + dir + '. Run npx funcs-mobile setup.')
  const files = await readdir(dir)
  const selected = tiers.filter(tier => files.includes(manifest.models[tier].file))
  if (!selected.length) throw Error('No base models found. Run npx funcs-mobile setup.')
  for (const entry of assets(selected)) {
    checked(entry, await localFile(dir, entry.file))
    console.log('Verified ' + entry.file)
  }
  if (files.includes('commerce.func')) checked(manifest.cartridges.commerce, await localFile(dir, 'commerce.func'))
  for (const file of files.filter(name => name.endsWith('.mobile.json'))) {
    const task = JSON.parse(await localFile(dir, file, 2_000_000))
    const intent = isCommandTask(task, file)
    for (const [tier, cartridge] of Object.entries(task.files)) {
      if (!selected.includes(tier)) throw Error('Missing model for ' + file + ' (' + tier + ')')
      if (typeof cartridge !== 'string' || !/^[\w-]+\.func$/.test(cartridge)) throw Error('Invalid cartridge in ' + file)
      const bytes = await localFile(dir, cartridge, cartridgeLimit(tier))
      const name = file.slice(0, -'.mobile.json'.length)
      const entry = manifest.cartridges[tier + '-' + name]
      if (intent) {
        if (cartridge !== 'intent-' + name + '.func') throw Error('Invalid cartridge in ' + file)
        checkIntent(bytes, file, task.commands)
      } else if (entry && entry.file === cartridge && digest(bytes) === entry.sha256) {
        // Prebuilt schemas can contain nested records and arrays.
        const schemas = await import('../dist/schemas.mjs')
        if (JSON.stringify(task.schema) !== JSON.stringify(schemas[name])) throw Error('Mismatched schema in ' + file)
      } else checkCartridge(bytes, tier, task.schema, cartridge)
      console.log('Checked ' + file + ' with ' + cartridge)
    }
  }
}

async function main() {
  const { values, positionals: [command, ...args] } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' }, demo: { type: 'boolean' },
      cartridge: { type: 'string' }, source: { type: 'string' }, out: { type: 'string' }, task: { type: 'string' }
    }
  })
  if (values.help || !command) return console.log(help)
  for (const [option, value] of Object.entries(values)) {
    if (value === '') throw Error('Provide a directory for --' + option + '.')
  }
  if (command === 'setup') return setup(resolve(values.out ?? 'funcs'), args, values)
  if (command === 'verify' && args.length <= 1 && !values.source && !values.task && !values.cartridge && !values.demo && !(args.length && values.out)) {
    return verify(resolve(args[0] ?? values.out ?? 'funcs'))
  }
  throw Error('Use setup [models] or verify [directory].')
}

main().catch(error => {
  console.error('funcs-mobile: ' + error.message + '\nRun npx funcs-mobile --help for usage.')
  process.exitCode = 1
})
