# Funcs for React Native

Extract fields and match commands offline on iOS and Android. Train a [Cartridge](#bring-your-own-cartridge) for either task in your browser or from the CLI. Your app owns the data and decides what to do with each result.

Use React Native 0.82+ with the New Architecture, a native build and Node.js 22+ for setup. Expo Go cannot load this native module. The package includes precompiled libraries, so app developers do not need Rust. For native apps see [Swift](#swift-without-react-native) or [Kotlin](#kotlin-without-react-native).

[Mobile docs](https://funcs.com/docs/mobile) · [Trainer](https://funcs.com/trainer) · [JavaScript and TypeScript](https://funcs.com/docs)

## Install and try the demo

Run these commands from the app directory containing `package.json`.

```sh
npm install @rosswaycaster/funcs-react-native
npx funcs-mobile setup --demo
```

For offline installation, run `npm pack @rosswaycaster/funcs-react-native` on a connected machine. Copy the tarball to the app directory and run `npm install` with its local path. Point setup at a local model mirror with `--source ./models`.

**iOS** — Run `(cd ios && bundle exec pod install)` after setup. If your project uses CocoaPods directly, use `(cd ios && pod install)`.

**Android** — Gradle includes the selected files on the next build. Supported architectures are arm64-v8a and x86_64.

Rebuild the app with its usual native build command. A JavaScript reload alone won’t update the bundled files. In a standard React Native project the commands are `npm run ios` and `npm run android`.

Call this function from an event handler, or try the included [App.tsx](example/App.tsx) in an empty project.

```ts
import { extract } from '@rosswaycaster/funcs-react-native'

async function readNote() {
  const note = 'Roasted 320 grams of washed Colombia.'
  const result = await extract.async(note, 'coffee.mobile.json')
  console.log(result.status, result.fields)
  // resolved  { origin: 'Colombia', process: 'washed', grams: 320 }
}
```

The demo adds the Light extractor, intent model, vocabularies, editor commands and a small coffee Cartridge to `funcs/` alongside `ios/` and `android/`. Setup verifies the downloads. No model download runs on the phone. **Keep training data and private files outside this folder.**

## Choose what to bundle

Use plain JavaScript for common formats. This call requires no model files.

```ts
import { extract } from '@rosswaycaster/funcs-react-native'

const result = extract('Paid 250 USD', { cost: { type: 'money', unit: 'USD' } })
console.log(result.fields.cost) // 250
```

For model calls, run one setup command from the app root. You can add models later.

| Command | Files added to `funcs/` |
| --- | --- |
| `npx funcs-mobile setup` | Light and intent with their vocabularies and the editor Cartridge |
| `npx funcs-mobile setup intent` | Intent, its vocabulary and the editor Cartridge |
| `npx funcs-mobile setup light` | Light and the extraction vocabulary |
| `npx funcs-mobile setup pro intent` | Pro and intent with their vocabularies and the editor Cartridge |
| `npx funcs-mobile setup --demo` | Default setup plus the coffee task |
| `npx funcs-mobile setup --task ./calls.trained` | Your trained commands, Cartridge and Intent model |
| `npx funcs-mobile verify` | Checks the files already installed, offline |

Setup reuses matching files. It won’t overwrite a different file or delete earlier models. Move obsolete files outside `funcs/` before your release. Re-run pod install on iOS whenever files change, then rebuild your app. Use `--source ./models` with a local mirror to avoid network access, or `--out ./path` for a custom destination. Automatic bundling expects the default location.

| Model | Model total | With one prebuilt Cartridge |
| --- | ---: | ---: |
| Light | 11.3 MB | 11.4 MB |
| Standard | 19.4 MB | 19.5 MB |
| Pro | 38.8 MB | 39.0 MB |
| Intent | 17.9 MB | 18.0 MB |

Totals include the required vocabulary and use uncompressed decimal MB. Extraction tiers share one vocabulary. Intent setup includes the editor Cartridge. Native code and working memory are separate. Include the applicable [model notices](https://github.com/rosswaycaster/funcs/blob/main/NOTICES.txt) with distributed assets.

## Use a prebuilt Cartridge

Run `npx funcs-mobile setup light --cartridge invoice`, then `npx funcs-mobile verify`. Run pod install on iOS and rebuild. The CLI bundles the matching files, so the phone can stay offline.

```ts
import { extract } from '@rosswaycaster/funcs-react-native'

async function readInvoice(text: string) {
  const result = await extract.async(text, 'invoice.mobile.json', { tier: 'light' })
  return result.fields
}
```

Substitute `booking` or `support` in both the command and filename. For Standard or Pro, change the setup tier and the code together. To bundle several tiers at once use `setup light standard pro --cartridge invoice`. For commands, `setup intent` includes editor. Use `setup intent --cartridge commerce` to add commerce as well.

## Bring your own Cartridge

Train in the [browser Trainer](https://funcs.com/trainer) or with the CLI. Setup bundles the Cartridge, matching model and your field or command definitions. Keep your examples outside the app.

**From the browser** — Choose **Extract fields** or [**Match commands**](https://funcs.com/trainer#intent), then **Load example** and **Train Cartridge**. Under **Use this Cartridge in a mobile app**, choose **Download mobile task**. Keep the filename and run the setup command shown there. For the video call example, use

```sh
npx funcs-mobile setup --task ~/Downloads/calls.mobile.json
```

**From the CLI** — Pass the training folder to the same setup command. Existing command folders from Funcs 0.2.0 work too. To start fresh, use Node.js 24+ and run

```sh
npx @rosswaycaster/funcs train init calls.json --intent
npx @rosswaycaster/funcs train calls.json
npx funcs-mobile setup --task ./calls.trained
```

Run `npx funcs-mobile verify`. On iOS run `pod install` in `ios/`. Rebuild your app and pass the task filename to `intent()`. The commands load automatically.

```ts
import { intent } from '@rosswaycaster/funcs-react-native'

export async function matchCall(text: string) {
  const match = await intent(text, 'calls.mobile.json')
  return match.status === 'resolved' ? match.id : null
}
```

With the example, `await matchCall('Let me see the sidebar')` returns `chat`. Confirm the suggestion before acting. For repeated requests, use `const palette = await intent.create('calls.mobile.json')`. The same [session methods](#route-commands-and-remember-corrections) work with your Cartridge. Use `palette.commands` to find the indices to disable.

### Extract fields

For the hiking example, use the same steps with a field task. Choose a tier to install just that model or omit it to install all trained tiers.

```sh
npx @rosswaycaster/funcs train init hikes.json
npx @rosswaycaster/funcs train hikes.json --tier all
npx funcs-mobile setup standard --task ./hikes.trained
npx funcs-mobile verify
```

After pod install on iOS and a native rebuild, reuse a session for repeated requests.

```ts
import { extract } from '@rosswaycaster/funcs-react-native'

async function readHikes(notes: string[]) {
  const model = await extract.create('hikes.mobile.json', { tier: 'standard' })
  try {
    for (const note of notes) {
      const result = await model.run(note)
      console.log(result.status, result.fields)
    }
  } finally {
    await model.dispose()
  }
}
```

Use the same tier you selected during setup. Light is the default. With the standard thresholds and no learned corrections, the extractor checks for missed fields automatically. Set `recoverMissing: false` to turn that check off. Test with unfamiliar inputs before automating actions. A high confidence score can still accompany a wrong answer.

## Route commands and remember corrections

Install the intent files with `npx funcs-mobile setup intent` or use the default setup. The example uses the editor Cartridge. Omit the Cartridge option for your own command list.

```ts
import { intent } from '@rosswaycaster/funcs-react-native'

const commands = [
  { id: 'duplicate_selection', label: 'Duplicate Selection' },
  { id: 'flatten_image', label: 'Flatten Image', disabled: true },
  { id: 'delete_selection', label: 'Delete Selection' }
]
const palette = await intent.create(commands, { cartridge: 'editor' })
try {
  const result = await palette.run('duplicate the selection')
  if (result.status === 'resolved' && result.route === 'act') {
    console.log(result.id) // duplicate_selection
  }
  await palette.learn('one more like this', 'duplicate_selection')
  const bytes = await palette.exportMemory() // Uint8Array
  // Persist these bytes in app-owned storage if the correction should survive a restart.
  await palette.resetMemory()
  await palette.loadMemory(bytes)
} finally {
  await palette.dispose()
}
```

Check `status` before acting. A disabled command can return `unavailable` with `route: 'act'` and no selected value. Handle unknown, partial and escalated results in the UI. Never infer permission from a score. For a single query use `await intent(text, commands, options)`.

Both session types support `run`, `learn`, `exportMemory`, `resetMemory`, `loadMemory` and `dispose`. Await all of them. Pass saved bytes as `memory` at creation to restore a compatible session. For extraction, call `await model.learn(text, { field: 'origin', span: 'Colombia' })`. Use `await model.swapCartridge('other.func')` only with the same schema and tier. Memory is local to each session. Treat exported memory as user data.

## Swift without React Native

**Try it in Xcode.** Download and unzip [FuncsDemo-iOS-0.2.1.zip](https://github.com/rosswaycaster/funcs/releases/download/mobile-v0.2.1/FuncsDemo-iOS-0.2.1.zip), open `FuncsDemo.xcodeproj`, select an iPhone simulator running iOS 16 or later and press Run. Both models are included. Tap **Run device checks** to test extraction, command matching and disabled commands. You only need Xcode.

**Add it to your own app.** The library supports iOS 15.1+, arm64 devices and arm64 or x86_64 simulators.

1. In Xcode choose **File → Add Package Dependencies → Add Local**. Select `Packages/Funcs` in the demo or the unpacked mobile package containing `Package.swift`. Add the **Funcs** product to your app target.
2. Add the demo’s lowercase `funcs/` directory as a **folder reference** in Copy Bundle Resources. For a custom task use the output of `npx funcs-mobile setup --task` instead. Confirm that the built app contains `YourApp.app/funcs/` and the selected files.
3. Import the module and call the engine from the main actor. The engine runs inference on a worker thread. For a different local directory use `FuncsEngine(models: directoryURL)`.

```swift
import Funcs

@MainActor
func readNote() async throws {
    let engine = FuncsEngine()
    let result = try await engine.extract("Roasted 320 grams of washed Colombia.",
                                          task: "coffee.mobile.json")
    print(result["fields"] as Any)
}
```

For a trained command task, add the local Swift package from `node_modules/@rosswaycaster/funcs-react-native` and bundle the `funcs/` directory from setup. Use `try await engine.intent(text, task: "calls.mobile.json")`. For the prebuilt editor, use `try await engine.intent(text, commands: commands, options: ["cartridge": "editor"])`.

## Kotlin without React Native

Use Android API 24+ and a 64-bit arm64-v8a or x86_64 target. Download [funcs-0.2.1.aar](https://github.com/rosswaycaster/funcs/releases/download/mobile-v0.2.1/funcs-0.2.1.aar) into `app/libs/`. It includes the Kotlin engine, native libraries and shrinker rule. Add it to your app’s `build.gradle.kts` and sync Gradle.

```kotlin
dependencies {
    implementation(files("libs/funcs-0.2.1.aar"))
}
```

Put your model files in `app/src/main/assets/funcs/`. The demo uses the same `funcs/` folder as the Xcode example. To generate it with the mobile package installed, run `npx funcs-mobile setup --demo --out app/src/main/assets/funcs` from the Android project. For your own task, replace `--demo` with `--task path/to/birding.mobile.json`. Rebuild your app.

```kotlin
import com.rosswaycaster.funcs.FuncsEngine

// In an Activity
private val engine by lazy { FuncsEngine(this) }

fun readNote() {
    engine.extract("Roasted 320 grams of washed Colombia.", "coffee.mobile.json") { result ->
        result.onSuccess { println(it.getJSONObject("fields")) }
              .onFailure { println(it.message) }
    }
}

override fun onDestroy() {
    engine.close()
    super.onDestroy()
}
```

For trained commands, run `npx funcs-mobile setup --task ./calls.trained --out app/src/main/assets/funcs`, rebuild, then call `engine.intent(text, "calls.mobile.json") { result -> … }`.

For an explicit list, use `engine.intent(text, commands, options) { result -> … }` with a JSON array of commands and JSON object of options. Native convenience methods create and dispose a session for each call. The React Native client also exposes reusable sessions over the same JSON protocol.

## Reuse a native session

Keep the engine alive across requests. For repeated Swift or Kotlin calls, use `try await engine.request(json)` or `engine.request(json) { result -> … }` with a JSON string. Decode each response before continuing. It contains either `{"value": …}` or `{"error": "…"}`. The following requests show a session whose returned `value.id` was `"0"`. Substitute the actual ID. Dispose the session even when a run fails.

```jsonl
{"op":"create","args":["extract","coffee.mobile.json",{"tier":"light"}]}
{"op":"run","id":"0","args":["Roasted 320 grams of washed Colombia."]}
{"op":"run","id":"0","args":["Roasted 250 grams of washed Colombia."]}
{"op":"dispose","id":"0"}
```

## Runtime and troubleshooting

- Hermes runs synchronous extraction and core helpers. A TurboModule sends JSON requests to the same Swift and Kotlin hosts used by standalone apps. Rust owns model storage, embeddings, transformer inference and span scoring on a worker thread. Model bytes stay out of the React Native bridge.
- The libraries embed QuickJS to run Funcs’ shared tokenizer, decision rules and learning logic. Only the bundled code runs. Cartridges are data. The mobile package ships no HTML or WASM assets.
- Model and vocabulary files are verified against the manifest. The engine reads local resources only. Use app-owned Cartridges and verify them before distribution. Avoid URLs, file paths, callbacks and regular expressions in neural options.
- For a missing native module, check autolinking and rebuild the native app. Run `npx funcs-mobile verify` before debugging the host. For missing files, check the final bundle paths and filenames. For a schema mismatch, copy the matching mobile schema, Cartridge and model tier from the same training run. On Android, target the supported 64-bit ABIs only.
- Run `npm test` in `mobile/` with Cargo and libclang to exercise the React Native client against the host Rust library. Full offline tests use the models in `../release-assets` or `FUNCS_CACHE_DIR`. Without them the real model tests skip. Check memory pressure and latency on your target devices before shipping.

## Measure performance in your app

Add [Benchmark.swift](example/Benchmark.swift) to a Swift app with both examples’ assets. Run `try await benchmarkFuncs()` once after launch in a release build. It prints session creation time and 20 sorted call times in milliseconds after three warmups. Extraction runs first, so intent creation shares an initialized engine. Repeat on the same device and check the printed fields and command ID before comparing timings. This measures the Swift host, including JSON and queue overhead. Measure your React Native UI separately.
