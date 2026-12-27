# Funcs (`funcs.com`)

Local AI functions for JavaScript and TypeScript: structured extraction (`extract`) and command/intent routing (`intent`) running in Browser WebGPU, `#![no_std]` Rust WASM SIMD128, and Node `>= 24` with zero runtime dependencies.

## Install

Use the scoped package [`@rosswaycaster/funcs`](https://www.npmjs.com/package/@rosswaycaster/funcs).

```sh
npm install @rosswaycaster/funcs
```

- **Zero runtime dependencies** (`"dependencies": {}`), zero `onnxruntime-web`, zero API keys.
- **Tiny package footprint** (`< 140 KB` packed npm tarball). Multi-MB base encoders are never bundled inside `node_modules` — they download lazily on first async use, verify SHA-256 + CRC32, and cache locally.

## Quick start

```js
import { extract, intent } from '@rosswaycaster/funcs'

const text = 'Contact nadia@northstar.io, budget 250 USD, due 2026-07-12'
const quick = extract(text, {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD', required: true },
  dueDate: { type: 'date', required: true }
})
console.log(quick.fields)

const palette = await intent.create(['Duplicate Selection', 'Export PNG'], {
  escalateBelow: 0.75
})
try {
  const match = await palette.run('export as a PNG')
  console.log(match.route, match.value)
} finally {
  palette.dispose()
}
```

Synchronous extraction runs in plain JavaScript. The palette loads the intent model on first use. Your application decides whether to act, ask for clarification or call another service.

## Train your own extraction cartridge

For a local walkthrough, run `npm run build`, `npm run pull:models -- all` and `npm run dev`. Open `/trainer` on the local server. Select **Load example** for bird sightings or **Create fields** to define your own fields. Select words and click a field name to label them, or type the expected value. Keep separate examples under **Test** for the before-and-after comparison.

Choose Light, Standard or Pro and click **Train cartridge**. Your examples stay in the browser. The worker loads the selected model and vocabulary and fits the same adapter as the CLI. Try new text, review mistakes, then download the `.func` and copy the JavaScript for that exact schema and tier. Use **Save JSON** before leaving the page to keep an editable task, and **Import JSON** to resume. You can also train all three tiers from that JSON with the CLI.

The training CLI is new in 0.1.1. The 0.1.0 package supports only `pull`, `inspect` and `verify`. From this checkout, build once with `npm run build` and try the editable starter. In an app with 0.1.1 installed, replace `node bin/funcs.mjs` with `npx funcs`.

```sh
node bin/funcs.mjs train init hikes.json
node bin/funcs.mjs train hikes.json --tier all
```

Use Node.js 24 or later. The CLI runs locally on CPU with WebAssembly. It uses the usual model cache and downloads missing weights on first use. For offline training add `--model-dir ./release-assets` or point it at a directory containing the appropriate base files and `ettin.vocab.json`. Training requires no API key, GPU or Python installation.

Edit the starter's `schema` and its `examples` and `test` arrays for your task. Each example pairs a message with the values you want back.

```json
{"input":"Hiked 9 miles on Silver Creek.", "output":{"trail":"Silver Creek","miles":9}}
```

- Use up to 20 flat scalar fields. Write `"trail": "string"` or a full spec such as `"price": {"type":"money","unit":"USD"}`. Include every field in at least one training example. The CLI currently trains extraction only. Nested objects and lists require a different trainer.
- Label every desired value. Omit absent fields and include some messages with `"output": {}`. Training values must come from the message, with the usual type normalization. For ambiguous values add a sibling `spans` object, e.g. `"spans": {"price":"$450k"}` or `"spans": {"trail":[17,29]}` using zero-based UTF-16 offsets and an exclusive end. Use short messages that fit one model window and labels up to 24 tokens long.
- Provide at least four training examples and a separate, nonempty `test` array. With only `examples`, supply at least six rows. The CLI reserves the last 20% rounded up for testing. Include unfamiliar phrasing, corrections and negatives. These minimums are for running the tool, not reliability targets.
- Optionally pass `--augment` to create up to one variation per training message by swapping same-field values between examples locally. Use it only when those values are interchangeable. No external generator is called.
- A trusted `.ts` or `.mjs` file can export the same object as its default export. Node executes these files. Use JSON for untrusted data.

The default tier is Light. Use `--tier all` to produce `light-hikes.func`, `standard-hikes.func` and `pro-hikes.func` from `hikes.json`. Each adapter fits the chosen model's hidden dimensions. The generated module selects the correct file. Keep it beside the cartridges.

```js
import { extract } from '@rosswaycaster/funcs'
import { schema, options } from './hikes.trained/task.mjs'

const model = await extract.create(schema, options('standard'))
const result = await model.run('We hiked 6 miles on Maple Ridge.')
console.log(result.fields)
model.dispose()
```

Use `--out <new-directory>` for another run. Verify a run with `node bin/funcs.mjs verify hikes.trained` using the generated `models.manifest.json`. Compare the base and trained metrics in `report.json` or use `--json` for automation. Errors identify missing, wrong or extra fields by row. Review them before shipping. Scores from tiny tests are noisy. Treat learned weights as sensitive if you used private data.

The CLI fits linear start and end classifiers on frozen token features and exports a span adapter and field weights. The homepage comparison used a separate research trainer that also handles lists and nested records. See the [CLI evaluation and reproducible tasks](./examples/training/README.md).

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
| `*.func` | `48–179 KB` raw for demos | Compiled domain cartridge (`booking`, `invoice`, `support`, `editor`, `commerce`) |
| `*.mem.func` | `4–16 KB` fixed | Portable `.learn()` correction memory (`int8` / `f32`, bounded spectral norm `<= 1.0`) |

Demo cartridges live in [`cartridges/`](./cartridges) so you can run the scripts in [`examples/`](./examples) directly.

Use the original [schema and field order](./site/data/demos.mjs) and the matching tier. Each file works with one base model. Only swap cartridges that share a schema.

| Model | Demo files |
|---|---|
| Light | `light-booking.func`, `light-invoice.func`, `light-support.func` |
| Standard | `standard-booking.func`, `standard-invoice.func`, `standard-support.func` |
| Pro | `pro-booking.func`, `pro-invoice.func`, `pro-support.func` |
| Intent | `intent-editor.func`, `intent-commerce.func` |

The five original flat filenames still work. They refer to the Light and intent cartridges. The larger extraction demos come from a separate trainer for nested schemas.

## Model downloads and CLI

The runtime uses [Hugging Face](https://huggingface.co/rosswaycaster/funcs-v0.1/tree/main) for base assets. Node and the CLI can fall back to [GitHub Releases](https://github.com/rosswaycaster/funcs/releases/tag/v0.1.0). The 0.1.1 CLI uses the matching v0.1.1 revision for the additional tier files on both mirrors. The CLI verifies manifest hashes and checks binary integrity.

For self-hosted or air-gapped deployments, pull weights once with the built-in CLI:

```sh
npx @rosswaycaster/funcs pull light intent --out ./public/funcs --cartridges
npx @rosswaycaster/funcs inspect ./public/funcs/booking.func
npx @rosswaycaster/funcs verify ./public/funcs
```

```ts
import { configure, preload } from '@rosswaycaster/funcs'

// Browser. In Node, use configure({ modelDir: './public/funcs' }) instead.
configure({ modelBaseUrl: '/funcs' })
await preload('light', { onProgress: ({ percent, phase }) => {} })
```

## Measured Performance & Honest Limits

- **Sync Tier 0 (`extract` & `@rosswaycaster/funcs/core`):** `< 1 ms` warm, `0` WASM/network loads.
- **Neural Extraction (`extract`):** Compressed model sizes are `8.3 MB` for Light, `15.3 MB` for Standard and `32.1 MB` for Pro. The booking, invoice and support cartridges use WebAssembly and add about `100 KB`, `140 KB` and `179 KB` per task for Light, Standard and Pro respectively, measured uncompressed.
- **Intent Routing (`intent`):** Uses `intent.base.func` (`15.8 MB` gz, Apache-2.0) in v0.1 with `~19 µs` `.learn()` updates.
- **When to escalate:** Open-ended prose generation, multi-document reasoning, or rare zero-shot schemas belong on a server LLM; pass `escalateBelow` (e.g. `0.75`) so low-confidence inputs return `route: 'escalate'` cleanly.

## License

MIT — see [`LICENSE`](./LICENSE) and [`NOTICES.txt`](./NOTICES.txt). Homepage: [https://funcs.com](https://funcs.com).
