# Funcs (`funcs.com`)

Local AI functions for JavaScript and TypeScript: structured extraction (`extract`) and command/intent routing (`intent`) running in Browser WebGPU, `#![no_std]` Rust WASM SIMD128, and Node `>= 24` with zero runtime dependencies.

## Install

Use [`@rosswaycaster/funcs`](https://www.npmjs.com/package/@rosswaycaster/funcs) for now. We’ve asked npm Support to review the unscoped name `funcs`.

```sh
npm install @rosswaycaster/funcs
```

- **Zero runtime dependencies** (`"dependencies": {}`), zero `onnxruntime-web`, zero API keys.
- **Tiny package footprint** (`< 140 KB` packed npm tarball). Multi-MB base encoders are never bundled inside `node_modules` — they download lazily on first async use, verify SHA-256 + CRC32, and cache locally.

## Quick Start

```ts
import { extract, intent } from '@rosswaycaster/funcs'

// 1. Structured extraction (sync Tier 0 < 1 ms, async zero-shot, or ~100 KB cartridge)
const quick = extract('Contact nadia@northstar.io, budget 250 USD, due 2026-07-12', {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD', required: true },
  dueDate: { type: 'date', required: true }
})

const booking = await extract.create(bookingSchema, {
  tier: 'light',                   // 'light' (8.3 MB gz) | 'standard' (15.3 MB) | 'pro' (32.1 MB)
  cartridge: '/funcs/booking.func',
  memory: savedTenantMem,          // optional portable .mem.func (4-16 KB)
  escalateBelow: 0.75
})
const res = await booking.run(rawEmail)
await booking.learn(rawEmail, { field: 'specialInstructions', span: 'Leave at dock B' })
const nextMem = booking.exportMemory() // Uint8Array (*.mem.func)

// 2. Command / intent routing with disabled awareness, abstention & .learn()
const palette = await intent.create(commands, {
  cartridge: '/funcs/editor.func',
  memory: savedUserMem,
  escalateBelow: 0.7
})
const action = await palette.run('nuke this frame')
await palette.learn('nuke this frame', 'delete_selection')
```

All results return an explicit status envelope (`resolved | partial | unknown | unavailable | escalate`) with `route: 'act' | 'clarify' | 'escalate'`, `issues[]`, and guaranteed `input.slice(start, end) === text` UTF-16 character spans.

## Public API

Root exports from `'@rosswaycaster/funcs'`:

- **`extract(text, schema, options?)`** — Synchronous deterministic extractor (`< 1 ms`, `0 MB` downloaded), plus **`extract.async()`** and **`extract.create()`** for neural WebGPU/WASM extraction with `.learn()`, `.swapCartridge()`, and `.mem.func` persistence.
- **`intent(text, options, config?)`** & **`intent.create(commands, config?)`** — Command and intent routing over 1–32 commands with `disabled` action blocking, mid-sentence retraction handling, `escalateBelow` abstention, and `~19 µs` live `.learn()` updates.
- **`configure(options)`** — Configure `modelBaseUrl`, `modelDir`, `cacheDir`, `mirrors`, `defaultTier`, and `backend`.
- **`preload(target?, options?)`** — Pre-download, SHA-256 + CRC32 verify, and cache `'light' | 'standard' | 'pro' | 'intent' | 'all'` with `onProgress` and `AbortSignal`.

Quiet deterministic utilities are also available from `'@rosswaycaster/funcs/core'`: `resolve`, `targets`, `quantities`, `normalizeQuantity`, `split`, `splitClauses`, `direction`, `pipe`, and `compose`.

## The 3-File `.func` Convention

| File | Size | Role |
|---|---|---|
| `*.base.func` | `8.3–32.1 MB` gz | Immutable INT4 base encoder (`light`, `standard`, `pro` [MIT]; `intent` [Apache-2.0]) |
| `*.func` | `48–101 KB` raw | Compiled domain cartridge (`booking`, `invoice`, `support`, `editor`, `commerce`); swaps in `< 1 ms` |
| `*.mem.func` | `4–16 KB` fixed | Portable `.learn()` correction memory (`int8` / `f32`, bounded spectral norm `<= 1.0`) |

Demo cartridges live in [`cartridges/`](./cartridges) so you can run the scripts in [`examples/`](./examples) directly.

## 2-Mirror Permanent Weight Preservation & CLI

Funcs verifies **SHA-256 + CRC32** on every download attempt and automatically fails over across two permanent public mirrors:

| Role | Mirror | Base URL | Notes |
|---|---|---|---|
| Primary CDN | Hugging Face Hub | `https://huggingface.co/funcs-com/funcs-v0.1/resolve/main/` | Free global CDN with full CORS (`Access-Control-Allow-Origin: *`); Browser + Node |
| Mirror | GitHub Releases (`v0.1.0`) | `https://github.com/rosswaycaster/funcs/releases/download/v0.1.0/` | Permanent repo archive; automatically skipped in browsers due to CORS redirect, automatic failover in Node & CLI |

For self-hosted or air-gapped deployments, pull weights once with the built-in CLI:

```sh
npx @rosswaycaster/funcs pull light intent --out ./public/funcs --cartridges
npx @rosswaycaster/funcs inspect ./public/funcs/booking.func
npx @rosswaycaster/funcs verify ./public/funcs
```

```ts
import { configure, preload } from '@rosswaycaster/funcs'

configure({ modelBaseUrl: '/funcs' })     // Browser same-origin
configure({ modelDir: './public/funcs' }) // Node air-gapped
await preload('light', { onProgress: ({ percent, phase }) => {} })
```

## Measured Performance & Honest Limits

- **Sync Tier 0 (`extract` & `@rosswaycaster/funcs/core`):** `< 1 ms` warm, `0` WASM/network loads.
- **Neural Extraction (`extract`):** `light` (`8.3 MB` gz, `~13 ms` WASM), `standard` (`15.3 MB` gz), `pro` (`32.1 MB` gz, `~20 ms` WebGPU). Specialized `~100 KB` cartridges (`booking.func` reaches `0.86` blind F1) improve domain accuracy and swap in `< 1 ms` with `0 B` linear memory growth.
- **Intent Routing (`intent`):** Uses `intent.base.func` (`15.8 MB` gz, Apache-2.0) in v0.1 with `~19 µs` `.learn()` updates.
- **When to escalate:** Open-ended prose generation, multi-document reasoning, or rare zero-shot schemas belong on a server LLM; pass `escalateBelow` (e.g. `0.75`) so low-confidence inputs return `route: 'escalate'` cleanly.

## License

MIT — see [`LICENSE`](./LICENSE) and [`NOTICES.txt`](./NOTICES.txt). Homepage: [https://funcs.com](https://funcs.com).
