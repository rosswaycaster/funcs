# Funcs

Extract fields from text and match requests to commands in the browser or Node.js 24+. Funcs runs locally with no API key and no runtime npm dependencies.

[Playground](https://funcs.com/playground) · [API reference](https://funcs.com/docs) · [Trainer](https://funcs.com/trainer)

```sh
npm install @rosswaycaster/funcs
```

## Extract fields

Start with `extract()` for recognizable values like email addresses, amounts and dates. It runs synchronously in JavaScript without a model download.

```js
import { extract } from '@rosswaycaster/funcs'

const result = extract('Email pat@example.com. Budget: $250.', {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD' }
})
console.log(result.fields)
// { contact: 'pat@example.com', budget: 250 }
```

For fields that depend on context, use `extract.async()` for one message or `extract.create()` to reuse a model. Funcs checks for missing fields by default. Set `recoverMissing: false` to skip this step. Review the fields and spans before use.

## Use a prebuilt cartridge

A cartridge helps a model find the fields for a specific task. Funcs downloads and verifies the matching files on first use, then caches them when storage is available.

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

Use `invoice`, `booking` or `support` with its matching schema. Keep the field order. You can change which fields are required. To switch models, add `tier: 'standard'` or `tier: 'pro'` alongside the cartridge name. Funcs uses your configured default tier or Light. For commands, pass `{ cartridge: 'editor' }` or `{ cartridge: 'commerce' }` to `intent.create()`.

## Match a command

`intent()` chooses among commands you supply. For repeated requests, create a palette once and dispose of it when you're done.

```js
import { intent } from '@rosswaycaster/funcs'

const palette = await intent.create(['Duplicate Selection', 'Export PNG'], {
  escalateBelow: 0.75
})
try {
  const match = await palette.run('export as a PNG')
  if (match.status === 'resolved') console.log(match.value)
  else console.log(match.status, match.ranked)
} finally {
  palette.dispose()
}
```

Your app decides whether to run the command, ask the user or call another service. Funcs never sends a request to an LLM.

## Train an extraction cartridge

A cartridge is a small file trained on labeled examples. It helps a model find fields like the total on an invoice. Train one in the [browser Trainer](https://funcs.com/trainer) or try the CLI.

```sh
npx funcs train init hikes.json
npx funcs train hikes.json --tier all
```

The CLI writes a separate `.func` file for each tier, a usage module and test results to `hikes.trained/`. Keep each cartridge with its matching Light, Standard or Pro model. [Test it on unfamiliar messages](https://funcs.com/docs#training) before relying on it.

## Self-hosting and offline deployment

The first model call loads weights and a vocabulary. Keep these files, the runtime and any cartridges locally for offline use. Set paths with `configure()` and load files early with `preload()`. See [offline setup](https://funcs.com/docs#cli).

## License

[MIT](./LICENSE) · [Model and third-party notices](./NOTICES.txt)
