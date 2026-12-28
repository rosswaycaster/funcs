import './native.js'
import { extract, intent } from '../../src/index.mjs'
import { MANIFEST } from '../../src/models.mjs'
import { isIntentHead } from '../../src/intent-head.mjs'
import { encodeBase64, decodeBase64 } from '../../src/utils.mjs'

const sessions = new Map()
let next = 0

const functions = { extract, intent }
const common = ['escalateBelow', 'cartridge', 'memory']
const allowedOptions = {
  extract: [...common, 'tier', 'presenceThreshold', 'confidenceThreshold', 'recoverMissing', 'ignorePresenceGate'],
  intent: [...common, 'disabled', 'mode', 'enableGuards', 'reverseAvg', 'clarifyMargin', 'clarifyEntropy', 'activationThreshold']
}

function binary(data) {
  const bytes = decodeBase64(data)
  if (!bytes) throw TypeError('Expected nonempty base64 memory')
  return bytes
}

function cartridge(name) {
  if (typeof name !== 'string') throw TypeError('Expected a bundled cartridge filename')
  if (Object.hasOwn(MANIFEST.cartridges, name)) {
    const entry = MANIFEST.cartridges[name]
    return nativeRead(entry.file, entry.sha256)
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.func$/.test(name)) {
    throw TypeError('Use a cartridge name or a .func filename without directories')
  }
  return nativeRead(name, '')
}

function options(kind, config = {}) {
  for (const key of Object.keys(config)) {
    if (!allowedOptions[kind].includes(key)) throw TypeError('Unsupported mobile option: ' + key)
  }
  if ('cartridge' in config) config.cartridge = cartridge(config.cartridge)
  if ('memory' in config) config.memory = binary(config.memory)
  if (kind === 'extract') {
    if (config.tier !== undefined && !['light', 'standard', 'pro'].includes(config.tier)) throw TypeError('Invalid tier')
  }
  return config
}

async function dispatch({ op, id, args = [] }) {
  if (op === 'create' || op === 'once') {
    const [kind, definition, config, text] = args
    if (typeof kind !== 'string' || !Object.hasOwn(functions, kind)) throw TypeError('Unknown function')
    if (typeof definition === 'string' && config?.cartridge !== undefined) {
      throw TypeError('The mobile task already specifies the cartridge')
    }
    const opts = options(kind, config)
    let input = definition
    // Parse inside the engine so native dictionaries cannot reorder trained fields.
    if (typeof definition === 'string') {
      if (!/^[a-zA-Z0-9_-]+\.mobile\.json$/.test(definition)) throw TypeError('Expected a .mobile.json filename')
      const task = JSON.parse(nativeDecode(nativeRead(definition, '')))
      if (kind === 'intent') {
        const file = 'intent-' + definition.slice(0, -'.mobile.json'.length) + '.func'
        if (task.files?.intent !== file || Object.keys(task.files).length !== 1 || 'schema' in task ||
            !Array.isArray(task.commands) || task.commands.some(c => typeof c?.id !== 'string' ||
              typeof c.label !== 'string' || Object.keys(c).length !== 2)) {
          throw TypeError('Expected an intent task in ' + definition)
        }
        opts.cartridge = cartridge(file)
        if (!isIntentHead(opts.cartridge)) throw Error('Expected a trained intent Cartridge in ' + file)
        input = task.commands
      } else {
        if (!task.schema || task.commands || task.files?.intent) throw TypeError('Expected an extraction task in ' + definition)
        const tier = opts.tier ?? 'light'
        if (!task.files?.[tier]) throw Error('No ' + tier + ' cartridge in ' + definition)
        opts.cartridge = cartridge(task.files[tier])
        input = task.schema
      }
    }
    const session = await functions[kind].create(input, opts)
    if (op === 'once') {
      try {
        return await session.run(text)
      } finally {
        session.dispose()
      }
    }
    const key = String(next++)
    sessions.set(key, { session, kind })
    return { id: key, hiddenDim: session.hiddenDim, commands: session.commands }
  }
  const entry = sessions.get(id)
  if (!entry) throw Error('Session disposed or lost. Create a new session.')
  const { session, kind } = entry
  switch (op) {
    case 'run': {
      const [text, config = {}] = args
      if ('cartridge' in config || 'memory' in config || 'tier' in config) {
        throw TypeError('Set cartridge, tier and memory at creation')
      }
      return session.run(text, options(kind, config))
    }
    case 'learn': return session.learn(...args)
    case 'exportMemory': return encodeBase64(session.exportMemory(...args))
    case 'loadMemory': await session.loadMemory(binary(args[0])); return
    case 'resetMemory': return session.resetMemory()
    case 'swapCartridge':
      if (kind !== 'extract') throw TypeError('Only extractors can swap cartridges')
      await session.swapCartridge(cartridge(args[0]))
      return
    case 'dispose':
      sessions.delete(id)
      return session.dispose()
    default: throw TypeError('Unknown operation')
  }
}

// A single Rust worker drains each promise before receiving the next request.
globalThis.funcsRequest = async json => {
  try {
    const value = await dispatch(JSON.parse(json))
    return JSON.stringify({ value: value ?? null })
  } catch (err) {
    return JSON.stringify({ error: String(err?.message || err) })
  }
}
