// Main browser-safe ESM barrel for Funcs v0.1 (`extract`, `intent`, `configure`, `preload`).
// Importing this module is fast and synchronous; WASM & model weights load lazily on first async call.

import { extract } from './extract.mjs'

extract.async = (text, schema, options) => import('./extract-neural.mjs').then(mod => mod.extractAsync(text, schema, options))
extract.create = (schema, options) => import('./extract-neural.mjs').then(mod => mod.createExtractor(schema, options))

export { extract }
export { intent } from './semantic.mjs'
export { configure, preload } from './models.mjs'
