# Funcs

Use `extract()` to find fields in text and `intent()` to match a request to one of your app’s commands. Both run locally in JavaScript or TypeScript, without an API key. Train a **Cartridge** for either task and use it in a browser, Node.js or an [iOS or Android app](https://funcs.com/docs/mobile#mobile-tasks).

[Playground](https://funcs.com/playground) · [Trainer](https://funcs.com/trainer) · [Docs](https://funcs.com/docs) · [Developer guide](https://github.com/rosswaycaster/funcs/blob/main/GUIDE.md)

## Install

```sh
npm install @rosswaycaster/funcs
```

Use Node.js 24+ or a browser bundler that serves WebAssembly assets. Run each example in its own `.mjs` file. The package has no runtime npm dependencies. For React Native, Swift or Kotlin, see [mobile setup](https://funcs.com/docs/mobile).

## Extract fields

[`extract()`](https://funcs.com/docs/extract) finds values like email addresses, amounts and dates without downloading a model.

```js
import { extract } from '@rosswaycaster/funcs'

const result = extract('Email pat@example.com. Budget: $250.', {
  contact: { type: 'email', required: true },
  budget: { type: 'money', unit: 'USD' }
})
console.log(result.fields)
// { contact: 'pat@example.com', budget: 250 }
```

For fields that depend on context, use `extract.async()` for one message or `extract.create()` to reuse a model. Try a prebuilt Cartridge for [invoices](https://funcs.com/playground#invoice), [bookings](https://funcs.com/playground#booking) or [support tickets](https://funcs.com/playground#support).

## Match commands

[`intent()`](https://funcs.com/docs/intent) suggests a command from a list you supply. Your app decides what to do with the match.

```js
import { intent } from '@rosswaycaster/funcs'

const commands = ['Duplicate Selection', 'Group Layers', 'Delete Selection']
const match = await intent('Group these layers', commands)
console.log(match.status, match.value)
// resolved Group Layers
```

Check the status and confirm the suggestion before acting. For repeated requests, use `intent.create(commands)`. To use a prebuilt Cartridge, pass `{ cartridge: 'editor' }` or `{ cartridge: 'commerce' }` as the second argument.

## Train a Cartridge

A Cartridge is a small `.func` file you train with examples and ship with your app. Pick a task in the browser Trainer and choose **Load example** to try it.

| Task | What you teach Funcs |
| --- | --- |
| [Extract fields](https://funcs.com/trainer) | Which amount is the total on an invoice |
| [Match commands](https://funcs.com/trainer#intent) | That “silence me” means **Mute Microphone** and “mute the speakers” should return **No match** |

Or start from the command line. Choose either example.

```sh
# Extract fields from hiking notes
npx funcs train init hikes.json
npx funcs train hikes.json

# Match video call commands
npx funcs train init calls.json --intent
npx funcs train calls.json
```

Each run creates a `.trained/` folder with your Cartridge, JavaScript module, mobile task and test results. [Try the examples](https://funcs.com/docs/cartridges#train) on fresh text before shipping. Use [Memories](https://funcs.com/docs/memories) for each user’s corrections.

For [mobile apps](https://funcs.com/docs/mobile#mobile-tasks), pass the folder to `npx funcs-mobile setup --task ./calls.trained` or choose **Download mobile task** in the Trainer. After setup and a rebuild, `await intent.create('calls.mobile.json')` loads the commands for you.

## Offline use

Funcs downloads and verifies model files on first use. For offline use, keep the runtime, models and Cartridges on the device. Set paths with [`configure()`](https://funcs.com/docs/configure) and load files early with [`preload()`](https://funcs.com/docs/preload). See [offline setup](https://funcs.com/docs/offline).

## Development

See [Contributing](https://github.com/rosswaycaster/funcs/blob/main/CONTRIBUTING.md) for local setup and tests, and the [changelog](https://github.com/rosswaycaster/funcs/blob/main/CHANGELOG.md) for release details.

## License

[MIT](./LICENSE) · [Model and third-party notices](./NOTICES.txt)
