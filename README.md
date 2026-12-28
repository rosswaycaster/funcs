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

For fields that depend on context, use `extract.async()` for one message or `extract.create()` to reuse a model. Classic checks for missing fields by default. Set `recoverMissing: false` to skip this step. Review the fields and spans before use.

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

Label examples in the [browser Trainer](https://funcs.com/trainer) or start with a sample task in your project.

```sh
npx funcs train init hikes.json
npx funcs train hikes.json --tier all
```

The CLI writes a separate `.func` file for each tier, a usage module and test results to `hikes.trained/`. Keep each cartridge with its matching Light, Standard or Pro model. [Test it on unfamiliar messages](https://funcs.com/docs#training) before relying on it.

## Mobile

Use [Funcs for React Native, Swift and Kotlin](https://funcs.com/docs#mobile) to bundle models with your app and run them offline. The [mobile guide](https://github.com/rosswaycaster/funcs/blob/mobile-v0.1.1/mobile/README.md) covers installation, trained tasks and command matching.

## Run offline

The first model call loads weights and a vocabulary. Keep these files, the runtime and any cartridges locally for offline use. Set paths with `configure()` and load files early with `preload()`. See [model setup and CLI](https://funcs.com/docs#cli).

## License

[MIT](./LICENSE) · [Model and third-party notices](./NOTICES.txt)
