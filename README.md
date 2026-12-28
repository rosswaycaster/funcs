# Funcs

Extract structured data from text and match requests to app commands in JavaScript or TypeScript. Funcs runs on your device, without an API key. The browser and Node.js package has no runtime npm dependencies.

[Website](https://funcs.com) · [Playground](https://funcs.com/playground) · [Docs](https://funcs.com/docs) · [Trainer](https://funcs.com/trainer) · [Developer guide](https://github.com/rosswaycaster/funcs/blob/main/GUIDE.md)

## Install

Use Node.js 24+ or a browser bundler that serves WebAssembly assets. Save each JavaScript example in its own `.mjs` file to run it with Node.js.

```sh
npm install @rosswaycaster/funcs
```

For React Native, Swift or Kotlin, follow the [mobile setup guide](https://funcs.com/docs/mobile). The [JavaScript](https://www.npmjs.com/package/@rosswaycaster/funcs) and [React Native](https://www.npmjs.com/package/@rosswaycaster/funcs-react-native) packages share a version. The model files and native binaries keep their original release tags until they change.

## Extract fields

Start with [`extract()`](https://funcs.com/docs/extract) for recognizable values like email addresses, amounts and dates. It runs synchronously in JavaScript without a model download.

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

A cartridge is a small file trained on labeled examples. It helps the model tell an invoice total from a subtotal, for example, without changing the model itself. Funcs downloads and verifies the matching files on first use, then caches them when storage is available.

```js
import { extract } from '@rosswaycaster/funcs'
import { invoice } from '@rosswaycaster/funcs/schemas'

const model = await extract.create(invoice, { cartridge: 'invoice' })
try {
  const result = await model.run('Invoice INV-2026-104 from Northstar Paper Co. Total $432.00.')
  console.log(result.fields.invoiceNumber, result.fields.total)
  // INV-2026-104 432
} finally {
  model.dispose()
}
```

Try [invoices](https://funcs.com/playground#invoice), [bookings](https://funcs.com/playground#booking) or [support tickets](https://funcs.com/playground#support). Import the matching schema (`invoice`, `booking` or `support`) from `@rosswaycaster/funcs/schemas`. Keep the field order. You can change which fields are required.

Start with Light, the default and smallest model. Add `tier: 'standard'` for a balance of speed and accuracy or `tier: 'pro'` for the highest accuracy on our [mixed synthetic benchmark](https://funcs.com/#benchmarks). Test on your own messages before choosing.

## Match a command

[`intent()`](https://funcs.com/docs/intent) chooses among commands you supply. For repeated requests, create a palette once and dispose of it when you're done.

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

This example prints `Export PNG`. Your app decides whether to run the command, ask the user or call another service. Funcs never sends a request to an LLM.

For the prebuilt command cartridges, pass `{ cartridge: 'editor' }` or `{ cartridge: 'commerce' }` to `intent.create()`.

## Train an extraction cartridge

For your own fields, label examples in the [browser Trainer](https://funcs.com/trainer) or try the CLI. These commands create a starter task and train it on all three extraction models.

```sh
npx funcs train init hikes.json
npx funcs train hikes.json --tier all
npx funcs verify hikes.trained
```

The CLI writes a separate `.func` file for each tier, a usage module and test results to `hikes.trained/`. Keep each cartridge with its matching Light, Standard or Pro model. [Test it on unfamiliar messages](https://funcs.com/docs/cartridges) before relying on it.

## Self-hosting and offline deployment

Funcs downloads the model files on first use. For offline use, keep the runtime, model files and any cartridges on the device. Set paths with [`configure()`](https://funcs.com/docs/configure) and load files early with [`preload()`](https://funcs.com/docs/preload). See [offline setup](https://funcs.com/docs/offline).

## Development

See [Contributing](https://github.com/rosswaycaster/funcs/blob/main/CONTRIBUTING.md) for local setup and tests, and the [changelog](https://github.com/rosswaycaster/funcs/blob/main/CHANGELOG.md) for release details.

## License

[MIT](./LICENSE) · [Model and third-party notices](./NOTICES.txt)
