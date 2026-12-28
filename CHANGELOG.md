# Changelog

All notable changes to `funcs` are documented in this file.

## mobile-v0.1.1

- Added offline extraction and command matching for React Native, Swift and Kotlin.
- Added the mobile setup command, a single-file Trainer export, an Xcode demo and an Android archive.
- Included automatic field recovery and a fix for hyphenated invoice numbers.

## v0.1.1 — 2026-12-27

- Added a standalone browser Trainer and a Node.js training command. Both fit extraction cartridges from labeled examples and evaluate on held-out text.
- Added Standard and Pro extraction demos and model-prefixed filenames. Kept the original Light and intent filenames compatible with v0.1.0.
- Added a training guide, a CLI reference, model comparisons and checks for incompatible trained cartridges.

## v0.1.0 — 2026-12-26

Initial public v0.1 release of **Funcs (`funcs.com`)**.

### Highlights
- **Focused root API (`'funcs'`):** `extract` (`extract()`, `extract.async()`, `extract.create()`), `intent` (`intent()`, `intent.create()`), `configure()`, and `preload()`.
- **Deterministic utilities (`'funcs/core'`):** `resolve`, `targets`, `quantities`, `normalizeQuantity`, `split`, `splitClauses`, `direction`, `pipe`, and `compose`.
- **Zero runtime dependencies:** `< 140 KB` packed npm tarball, zero `onnxruntime-web`, browser WebGPU compute shaders + `#![no_std]` Rust WASM SIMD128 fallback (`0` host imports) + Node `>= 24`.
- **3-file `.func` format:** Quantized `*.base.func` encoders (`light`, `standard`, `pro`, `intent`), `< 105 KB` hot-swappable `*.func` domain cartridges (`booking`, `invoice`, `support`, `editor`, `commerce`), and `4–16 KB` `.mem.func` `.learn()` persistence.
- **2-mirror delivery & CLI:** Automatic SHA-256 + CRC32 verified delivery from Hugging Face Hub (`rosswaycaster/funcs-v0.1`, Browser + Node CORS CDN) with Node/CLI failover to GitHub Releases (`v0.1.0`), plus `npx @rosswaycaster/funcs pull | inspect | verify`.
