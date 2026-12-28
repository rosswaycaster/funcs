---
license:
- mit
- apache-2.0
tags:
- javascript
- webgpu
- wasm
---
# Funcs v0.2.1

[Funcs](https://funcs.com) extracts structured fields and matches app commands locally in JavaScript and TypeScript. This repository hosts the base models, vocabularies and demo cartridges for the [v0.2.1 release](https://github.com/rosswaycaster/funcs/releases/tag/v0.2.1).

## Download

Use Node.js 24 or later with the scoped package. Replace `all` with a single model name for a smaller download.

```sh
npx @rosswaycaster/funcs@0.2.1 pull all --out ./models --cartridges
npx @rosswaycaster/funcs@0.2.1 verify ./models
```

## Match the cartridge to its model

| Model | Vocabulary | Demo cartridges |
|---|---|---|
| Light | Ettin | `light-booking.func`, `light-invoice.func`, `light-support.func` |
| Standard | Ettin | `standard-booking.func`, `standard-invoice.func`, `standard-support.func` |
| Pro | Ettin | `pro-booking.func`, `pro-invoice.func`, `pro-support.func` |
| Intent | MiniLM | `intent-editor.func`, `intent-commerce.func` |

Use the matching [field definitions](https://github.com/rosswaycaster/funcs/blob/v0.2.1/site/data/demos.mjs) in their original order. The five original v0.1.0 names remain available. Booking, invoice and support without a prefix use Light. Editor and commerce without a prefix use Intent.

## Train on your own text

Use the [Trainer](https://funcs.com/trainer) or follow the [CLI guide](https://funcs.com/docs/cartridges). Train a Cartridge for fields or commands. Use it in a browser, Node.js or an [iOS or Android app](https://funcs.com/docs/mobile#mobile-tasks). The trained task includes the field definitions or command IDs and labels. The base weights are unchanged in 0.2.1. The bundled extraction demos include nested schemas trained separately. Compare results on held-out examples before using a cartridge for automated decisions.

See [models.manifest.json](https://github.com/rosswaycaster/funcs/blob/v0.2.1/models.manifest.json) for sizes, SHA-256 checksums and licenses. [NOTICES.txt](https://github.com/rosswaycaster/funcs/blob/v0.2.1/NOTICES.txt) lists upstream sources.
