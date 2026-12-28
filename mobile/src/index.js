import native from '../specs/NativeFuncsMobile'
import { extract } from '../../src/extract.mjs'
import { encodeBase64, decodeBase64 } from '../../src/utils.mjs'
export * from '../../src/core.mjs'

async function request(op, id, ...args) {
  if (!native) throw Error('FuncsMobile is missing. Rebuild your native app after installing the package.')
  const json = JSON.stringify({ op, id, args }, (_, value) => {
    if (value instanceof Uint8Array) return encodeBase64(value)
    if (value instanceof RegExp || typeof value === 'function' || value instanceof ArrayBuffer) {
      throw TypeError('Use JSON values and Uint8Array memory for mobile calls')
    }
    return value
  })
  const reply = JSON.parse(await native.request(json))
  if (reply.error) {
    if (/(?:Cannot (?:read|open) |Missing bundled asset: )funcs\//i.test(reply.error)) {
      throw Error(reply.error + ' Run npx funcs-mobile setup in the app folder. Run pod install on iOS, then rebuild the app.')
    }
    throw Error(reply.error)
  }
  return reply.value === null ? undefined : reply.value
}

async function create(kind, definition, config = {}) {
  const { id, hiddenDim, commands } = await request('create', null, kind, definition, config)
  const call = (op, ...args) => request(op, id, ...args)
  let closing
  return {
    ...(kind === 'extract'
      ? { backend: 'native', hiddenDim, swapCartridge: name => call('swapCartridge', name) }
      : { commands }),
    run: (text, options = {}) => call('run', text, options),
    learn: (...args) => call('learn', ...args),
    exportMemory: async (options = {}) => decodeBase64(await call('exportMemory', options)),
    loadMemory: bytes => call('loadMemory', bytes),
    resetMemory: () => call('resetMemory'),
    dispose: () => closing ??= call('dispose')
  }
}

function once(kind, text, definition, config = {}) {
  return request('once', null, kind, definition, config, text)
}

extract.async = (text, schema, options) => once('extract', text, schema, options)
extract.create = (schema, options) => create('extract', schema, options)
export { extract }
export const intent = (text, commands, options) => once('intent', text, commands, options)
intent.create = (commands, options) => create('intent', commands, options)
