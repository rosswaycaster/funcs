# Funcs developer guide

[Quick start](README.md) · [Docs](https://funcs.com/docs) · [Playground](https://funcs.com/playground) · [Trainer](https://funcs.com/trainer)

Install Funcs in a JavaScript or TypeScript project. Use Node.js 24+ for the CLI and Node examples. The JavaScript examples use ES modules. For the browser, use an ESM bundler that serves the package’s WebAssembly assets.

```sh
npm install @rosswaycaster/funcs
```

## Cartridges

A **Cartridge** is a small `.func` file you train with examples and ship with your app. Choose one task per Cartridge.

- [Extract fields](#train-your-own-extraction-cartridge) to teach `extract()` which words belong in each field.
- [Match commands](#train-a-command-palette) to teach `intent()` which command to suggest and when to return no match.

Train in the [browser](https://funcs.com/trainer) or from the command line. Both run locally and use the same task files. For changes specific to one user, save [Memories](https://funcs.com/docs/memories).

### Use a prebuilt Cartridge

Funcs downloads and verifies the matching files on first use, then caches them when storage is available. For an invoice, import the matching schema and pass the Cartridge name.

```js
import { extract } from '@rosswaycaster/funcs'
import { invoice } from '@rosswaycaster/funcs/schemas'

const model = await extract.create(invoice, { cartridge: 'invoice' })
try {
  const result = await model.run('Invoice INV-2026-104 from Northstar Paper Co. Total $432.00.')
  console.log(result.fields)
} finally {
  model.dispose()
}
```

Use `invoice`, `booking` or `support` with its matching schema. Keep the field order. You can change which fields are required. To switch models, add `tier: 'standard'` or `tier: 'pro'` alongside the Cartridge name. Funcs uses your configured default tier or Light.

For commands, pass `{ cartridge: 'editor' }` or `{ cartridge: 'commerce' }` to `intent.create()`.

Start with Light for speed and the smallest download. Standard balances accuracy and size. Pro scored highest on our mixed benchmark. Check each tier against examples from your app.

## Public API

### Extract fields

Use `extract()` for structured values such as email addresses, amounts and dates. It runs synchronously in JavaScript without downloading a model. Save this as `note.js` and run `node note.js`.

```js
import { extract } from '@rosswaycaster/funcs'

const text = 'Email pat@example.com. Budget: $250.'
const result = extract(text, {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD' }
})

console.log(result.status) // 'resolved'
console.log(result.fields) // { contact: 'pat@example.com', budget: 250 }
console.log(result.spans.budget.text) // '$250'
```

- Synchronous fields support `email`, `url`, `date`, `money`, `duration`, `percent`, `number`, `enum` and `string`. For strings, use labeled text such as `name: Ada` or supply a `pattern` regular expression. For enums, list the allowed `values`.
- For values that depend on context, try `await extract.async(text, schema, { tier: 'light' })`. Neural extraction also supports booleans, objects and arrays. Training your own Cartridge has [narrower schema requirements](#prepare-examples).
- For repeated calls, use `await extract.create(schema, options)`, then `await model.run(text)`. Use this form to learn corrections, restore memory or swap a Cartridge. Call `model.dispose()` when finished.

Check `status` before using the fields. With `partial`, review `issues` and the values that were found. With `unknown`, ask for more information. Neural extraction can also return `escalate` with empty fields when a prediction falls below `escalateBelow`. A resolved result can still be wrong.

#### Automatic checks for missing fields

Starting with version 0.1.2, Funcs automatically checks the source text for missing values, with or without a Cartridge. It uses the same model and needs no extra download or training.

To skip the checks, pass `{ recoverMissing: false }` to `extract.async()` or `extract.create()`. You can also override the setting for one call with `await model.run(text, { recoverMissing: false })`.

With a Cartridge, Funcs also compares possible matches for each field. Review the values and their source spans before use. A record can gain incorrect fields, and repeated items can change order.

With the [invoice schema](site/data/schemas.mjs) and a Cartridge, recovery also checks English labels, dates, payment status and line items. This pass requires `vendor` and `invoiceNumber` strings and a `total` money field. It looks for `description`, `qty`, `unitPrice` and `lineTotal` in labeled tables, CSV and receipt text. It can read amounts such as `1,250.50` and `1.250,50`. It treats a comma followed by three digits as a thousands separator. It can regroup rows, replace a conflicting prediction or remove values from a canceled invoice. It only returns amounts present in the input. Arithmetic helps check column assignments. It never fills in a missing total by multiplying prices.

The [invoice Playground](https://funcs.com/playground#invoice) loads the invoice Cartridge automatically. Try this text.

```text
Invoice #0042 from Pine Studio
2 x Lamps @ $30 = $60
VAT (10%): $6
Grand total USD 66
```

Check the highlighted source for each value. In two tests of 150 synthetic English messages each, short lines containing only an item and an amount were easy to miss. Scans and OCR noise need separate testing.

Funcs skips these checks when you set `confidenceThreshold` or `presenceThreshold`, pass `ignorePresenceGate: true`, or use memory with learned corrections. It also skips inputs longer than eight model windows and can skip examples or hypothetical records. For `escalateBelow`, it preserves low scores and treats a value without a model score as zero. Synchronous `extract()` does not use `recoverMissing`.

### Match commands

Pass 1–32 distinct command labels, as strings or objects. Funcs returns a match and leaves execution to your app.

```js
import { intent } from '@rosswaycaster/funcs'

const commands = [
  { id: 'duplicate', label: 'Duplicate Selection' },
  { id: 'flatten', label: 'Flatten Image', disabled: true },
  { id: 'delete', label: 'Delete Selection' }
]
const match = await intent('Duplicate Selection', commands, { escalateBelow: 0.75 })
if (match.status === 'resolved') console.log(match.id) // 'duplicate'
```

Use `status` to decide what to do. An unavailable command can still have `route: 'act'`.

| Status | Suggested response |
| --- | --- |
| `resolved` | Check permissions and any required confirmation before acting. |
| `unavailable` | Explain why the command is disabled. |
| `unknown` | Ask for clarification or show alternatives. |
| `escalate` | Ask the user or call a fallback service if your app permits it. |

The threshold is optional. Funcs never forwards the message to another model on your behalf. Some ambiguous or contradictory requests return `unknown` even with a threshold.

For repeated queries, create a palette with `await intent.create(commands, options)`. Pass zero-based disabled indices to `await palette.run(text, { disabled: [1] })`. Teach a phrase with `await palette.learn(text, commandId)`, save the bytes from `palette.exportMemory()` and restore them with `await palette.loadMemory(bytes)`. Dispose of the palette when finished. See [the complete example](examples/intent-learn.mjs).

### Train a command palette

Use **Match commands** in the [Trainer](https://funcs.com/trainer#intent) or run the following in Node.js 24+. Choose **Load example** to try the video call commands. The Trainer and CLI compare your Cartridge with the default matcher.

```sh
npx funcs train init calls.json --intent
npx funcs train calls.json
npx funcs verify calls.trained
```

Edit the starter or import a saved Trainer task. Use `"kind": "intent"` and list 1–32 distinct `commands` as strings or objects such as `{"id":"mute","label":"Mute Microphone"}`. Supply at least one training request per command. Each entry in `examples` or `test` has one of these forms.

```json
[
  {"input":"Silence my audio","output":"mute"},
  {"input":"Change the volume","output":null,"group":"Speaker controls"},
  {"input":"Can people hear me?","output":null}
]
```

- Use the command ID for `output`, or the label for a string command. Use `null` for **No match**. An optional `group` teaches a separate rejection class. Group similar requests together, such as speaker controls or another participant’s microphone. Include different targets, status questions, cancellations and opposite actions.
- Start with about 32 varied requests per command. Keep a separate `test` array with new wording and realistic proportions of unsupported requests. The CLI can reserve the last 20% of each class, rounded up, if you omit `test`. It always keeps one training example per class. An explicit empty array skips evaluation in the CLI. The browser requires test examples.
- In `calls.trained/report.json`, compare `models.intent.base` and `models.intent.trained`. Precision counts correct choices among all matches, including false matches on unsupported inputs. Recall counts correct choices among supported requests, including ones the model declined. Check `byCommand`, `errors` and `falseMatches`. A missing denominator gives `null`. Retest on fresh messages after making changes.

```js
import { intent } from '@rosswaycaster/funcs'
import { commands, options } from './calls.trained/task.mjs'

const palette = await intent.create(commands, options())
try {
  const match = await palette.run('Let me see the sidebar')
  if (match.status === 'resolved') console.log('Suggested command', match.id)
} finally {
  palette.dispose()
}
```

Keep the generated module and Cartridge together. Use the same labels and IDs at runtime. You may reorder commands and disable individual ones. Literal labels take priority over learned phrases. Retrain to change an explicit rejection. The Cartridge includes command names and IDs, classifier weights and checksums of unsupported training requests. Keep the original task for editing.

On [mobile](mobile/README.md#bring-your-own-cartridge), run `npx funcs-mobile setup --task ./calls.trained` from the app directory. For a browser-trained task, choose **Download mobile task** and run the setup command shown in the Trainer. Rebuild your app and use `await intent.create('calls.mobile.json')` from the React Native package. The task includes the command IDs and labels.

Treat confidence as a ranking score. An unfamiliar request can still look like a supported command. Show a suggestion and confirm before taking action.

### Configure and preload

Call `configure()` before loading a model to set its location, cache, default extraction tier or backend. Use `preload('light')` to fetch the Light weights and vocabulary ahead of time. Other targets are `standard`, `pro`, `intent` and `all`. See [offline setup](#self-hosting-and-offline-deployment).

The optional `@rosswaycaster/funcs/core` entry point provides nine synchronous helpers for matching items, parsing quantities and splitting instructions. See [the core reference](https://funcs.com/docs/resolve).

## Train your own extraction Cartridge

An extraction Cartridge teaches Funcs where your fields start and end. Use the same extraction model and field definitions when you run it.

### In the browser

1. Choose **Extract fields** in the [Trainer](https://funcs.com/trainer). Select **Load example** for bird sightings, **Create fields** for a blank task or **Import examples** to resume.
2. Under **Training**, select text and click a field name to label it. Leave missing fields blank. Label different messages under **Test**.
3. Choose Light, Standard or Pro and click **Train Cartridge**. The browser loads the model and vocabulary as needed. Your messages stay in the browser.
4. Review the results and try new text. Choose **Download Cartridge** and copy the code under **Use this Cartridge in JavaScript**. Return to **Edit examples** and choose **Save examples** to keep an editable task.

### From the command line

Run the following in your project. If you already saved a task as `hikes.json` in the Trainer, skip the first command.

```sh
npx funcs train init hikes.json
npx funcs train hikes.json --tier all
npx funcs verify hikes.trained
```

The starter works as written. The default tier is Light. Use `--tier standard` or `--tier pro` for a single larger model. With `--tier all`, the CLI creates `light-hikes.func`, `standard-hikes.func` and `pro-hikes.func` in `hikes.trained/`. Each run needs a new output directory. Use `--out hikes-v2` for a second run.

Keep the generated `task.mjs` and `task.d.mts` beside the Cartridges. Save this as `run.js` next to the `hikes.trained/` folder and run `node run.js`.

```js
import { extract } from '@rosswaycaster/funcs'
import { schema, options } from './hikes.trained/task.mjs'

const model = await extract.create(schema, options('standard'))
try {
  const result = await model.run('We hiked 6 miles on Maple Ridge.')
  console.log(result.status, result.fields)
} finally {
  model.dispose()
}
```

### Prepare examples

Set the fields in `schema`. Each row in `examples` and `test` pairs a message with the desired values.

```json
{
  "input": "Hiked 9 miles on Silver Creek.",
  "output": { "trail": "Silver Creek", "miles": 9 }
}
```

- Use 1–20 flat scalar fields. Write `"trail": "string"` or a full spec like `"price": {"type":"money","unit":"USD"}`. The trainer supports the synchronous field types plus `boolean`. It does not train nested objects, lists, regex patterns or intent commands.
- Include every field at least once in training. Labels must come from the text and match the expected type after normalization. For repeated values, add `"spans": {"trail":[17,29]}` alongside `output`. Those offsets select `Silver Creek` above using JavaScript’s `slice(start, end)` convention. Each label must span 1–24 complete tokens. Keep the schema and message short enough to fit one model window.
- Provide at least four training rows and a separate nonempty `test` array. If you omit `test`, provide at least five rows. The CLI holds out the last 20%, rounded up. Use distinct messages across both sets. Include unfamiliar phrasing, corrections and examples with no requested values (`"output": {}`).
- Use `--augment` only if swapping same-field values between examples makes sense. It can add up to one variation per training row.
- JSON is the simplest format to share. A trusted `.ts` or `.mjs` file can export a task as its default export. Node executes these files. Keep private examples, learned weights and user memory out of public repositories.

### Check the results

`verify` checks the Cartridges present against the generated manifest. For `--tier all`, check that it reports all three files. To check accuracy, compare `models.standard.base` and `models.standard.trained` in `report.json` for the Standard run. Use `--json` on the training command for machine-readable output.

**Precision** is the share of returned values that were correct. **Recall** is the share of expected values found. A wrong value hurts both. Review missing, wrong and extra fields by row. A score is `null` if there are no values to measure.

[Reproduce three training examples](examples/training/README.md) to see how results vary. The homepage comparison uses separately trained booking, invoice and support Cartridges that can handle nested records. It does not measure the public Trainer’s performance on your data.

## Self-hosting and offline deployment

The default runtime downloads missing model and vocabulary files from [Hugging Face](https://huggingface.co/rosswaycaster/funcs-v0.1/tree/main) and verifies them before use. Browsers cache them when storage is available. Node uses a disk cache, normally `~/.cache/funcs/v0.1`. Set `FUNCS_CACHE_DIR` to change it. Node and the CLI can fall back to [GitHub Releases](https://github.com/rosswaycaster/funcs/releases/tag/v0.1.0) for base files. Tier-specific demo Cartridges use [v0.1.1](https://github.com/rosswaycaster/funcs/releases/tag/v0.1.1).

To host the assets yourself, download the tiers you need. Replace `light intent` with `all` to include Standard and Pro. Omit `--cartridges` to skip the demos.

```sh
npx funcs pull light intent --out ./public/funcs --cartridges
npx funcs inspect ./public/funcs/light-booking.func
npx funcs verify ./public/funcs
```

```js
import { configure, preload } from '@rosswaycaster/funcs'

// Browser, when your server serves public/ at the site root
configure({ modelBaseUrl: '/funcs' })
await preload('light', {
  onProgress: ({ phase, percent }) => console.log(phase, percent)
})
```

For Node, use `configure({ modelDir: './public/funcs' })`. For offline CLI training, add `--model-dir ./public/funcs` to the training command. Include the selected tier’s `.base.func` and `ettin.vocab.json`.

Explicit model locations bypass the built-in persistent model cache and mirror fallback. For offline browser use, have your app cache the JavaScript, WebAssembly, weights, vocabulary and any Cartridges it needs. Test a fresh page load with the network disabled.

### Match files to models

For commands, use the Intent model and keep the IDs and labels from training.

For extraction, use the matching [field definitions and order](site/data/schemas.mjs) for each [prebuilt extraction Cartridge](cartridges/). You can change which fields are `required` without retraining. In a list, a required child field applies to each item found. Use `await model.swapCartridge(file)` for another Cartridge with the same schema and tier. Create a new extractor if either changes.

| Model | Model total | With one prebuilt Cartridge | Prebuilt Cartridges |
| --- | ---: | ---: | --- |
| Light | 11.3 MB | 11.4 MB | `booking.func`, `invoice.func`, `support.func` |
| Standard | 19.4 MB | 19.5 MB | `standard-booking.func`, `standard-invoice.func`, `standard-support.func` |
| Pro | 38.8 MB | 39.0 MB | `pro-booking.func`, `pro-invoice.func`, `pro-support.func` |
| Intent | 17.9 MB | 18.0 MB | `editor.func`, `commerce.func` |

Sizes are uncompressed decimal MB from the [manifest](models.manifest.json). Totals include the required vocabulary. Extraction tiers share it. Named Light and Intent Cartridges use the original filenames. Standard and Pro use the tier-prefixed files. Per-user `.mem.func` files hold corrections. Their size depends on the labels and the export format (`f32` by default, or `int8`).

## Performance and limits

Neural model loading and inference time vary with the device, input and schema. Automatic extraction can use WebGPU when available. Extraction Cartridges and intent use WebAssembly by default. Measure first load separately from repeated calls.

Evaluate on representative messages the model has never seen, including values missing from the training set. Small test sets can give misleading scores. Keep a fresh test set if you tune against earlier results. For open-ended generation or reasoning across documents, use a separate service when appropriate.
