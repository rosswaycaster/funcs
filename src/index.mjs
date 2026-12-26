// Main browser-safe ESM barrel for Funcs v0.1 (`extract`, `intent`, `configure`, `preload`).
// Importing this module is fast and synchronous; WASM & model weights load lazily on first async call.

export { extract } from './extract.mjs'
export { intent } from './semantic.mjs'
export { configure, preload } from './models.mjs'
