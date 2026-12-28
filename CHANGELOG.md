# Changelog

All notable changes to `funcs` are documented in this file.

## v0.2.1 — 2026-12-28

- Use a custom `intent()` Cartridge in React Native, Swift or Kotlin. Run `funcs-mobile setup --task` with a CLI training folder or a mobile task from the Trainer. Setup includes the commands and verifies the Cartridge against the Intent model.

## v0.2.0 — 2026-12-28

- Train a Cartridge for `intent()` in the browser Trainer or with `npx funcs train init calls.json --intent`. Label requests with a command or **No match** and compare the results on separate test examples.
- Use custom command Cartridges in browsers and Node.js. Mobile supports custom extraction Cartridges and prebuilt command Cartridges.

## v0.1.3 — 2026-12-28

- Use a prebuilt cartridge by name with the matching schema from `@rosswaycaster/funcs/schemas`. Standard and Pro now load the matching tier. Light and intent keep their existing filenames.
- Added `funcs-mobile setup --cartridge invoice` and matching setup for booking, support, editor and commerce. The native libraries are unchanged.
- Updated Playground examples, timing and model sizes. The docs now show automatic downloads first and group manual setup under offline deployment.

## v0.1.2 — 2026-12-28

- The JavaScript and React Native npm packages now share a release version. React Native retains the v0.1.1 native binaries, which already include the extraction fixes below.
- Model-based extraction now checks for missing fields by default, with or without a cartridge. Set `recoverMissing: false` to skip the checks. Custom confidence or presence thresholds, a disabled presence gate and learned corrections also skip them.
- Fixed a case where extraction mistook part of a hyphenated invoice number for a measurement.

## React Native v0.1.1 — 2026-12-27

- Added a React Native package with synchronous Hermes helpers and offline neural sessions. iOS and Android use the same native Rust inference code and cartridges through Swift and Kotlin, with no WebView.
- Added `npx funcs-mobile setup --demo` for a working extraction and command example, offline verification and automatic model bundling in React Native builds.
- The browser Trainer and CLI export a mobile schema with the trained field order and cartridge filenames. Mobile setup can also import v0.1.1 CLI output directly.
- Added a local Swift package, an Xcode demo with five on-device checks and a standalone Android archive for Kotlin apps.

## v0.1.1 — 2026-12-27

- Added a standalone browser Trainer and a Node.js training command. Both fit extraction cartridges from labeled examples and evaluate on held-out text.
- Added Standard and Pro extraction demos and model-prefixed filenames. Kept the original Light and intent filenames compatible with v0.1.0.
- Added a training guide, a CLI reference, model comparisons and checks for incompatible trained cartridges.

## v0.1.0 — 2026-12-26

Initial public v0.1 release of **Funcs (`funcs.com`)**.

### Highlights
- **Focused root API (`'@rosswaycaster/funcs'`):** `extract` (`extract()`, `extract.async()`, `extract.create()`), `intent` (`intent()`, `intent.create()`), `configure()`, and `preload()`.
- **Deterministic utilities (`'@rosswaycaster/funcs/core'`):** `resolve`, `targets`, `quantities`, `normalizeQuantity`, `split`, `splitClauses`, `direction`, `pipe`, and `compose`.
- **Zero runtime dependencies:** `< 140 KB` packed npm tarball, zero `onnxruntime-web`, browser WebGPU compute shaders + `#![no_std]` Rust WASM SIMD128 fallback (`0` host imports) + Node `>= 24`.
- **3-file `.func` format:** Quantized `*.base.func` encoders (`light`, `standard`, `pro`, `intent`), `< 105 KB` hot-swappable `*.func` domain cartridges (`booking`, `invoice`, `support`, `editor`, `commerce`), and `4–16 KB` `.mem.func` `.learn()` persistence.
- **2-mirror delivery & CLI:** Automatic SHA-256 + CRC32 verified delivery from Hugging Face Hub (`rosswaycaster/funcs-v0.1`, Browser + Node CORS CDN) with Node/CLI failover to GitHub Releases (`v0.1.0`), plus `npx @rosswaycaster/funcs pull | inspect | verify`.
