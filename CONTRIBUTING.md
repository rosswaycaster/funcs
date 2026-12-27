# Contributing to Funcs

Thank you for helping improve **Funcs** (`funcs.com`).

## Design Principles

1. **Zero runtime dependencies:** `package.json` `"dependencies"` must remain `{}`. Never add `onnxruntime-web` or external runtime npm dependencies.
2. **Browser-safe ESM in `src/`:** Do not introduce top-level `node:*` imports in `src/`. Use `process.getBuiltinModule?.(...)` lazily only for Node-specific filesystem/cache paths.
3. **Readable source, automated build:** Keep `src/`, `types/`, and `bin/` clean and human-readable; run `npm run build` to produce `dist/`.
4. **No multi-MB weights in git:** Keep `*.base.func`, `*.vocab.*`, `dist/`, `node_modules/`, `site/funcs/`, and `release-assets/` out of version control. Only the small demo and benchmark cartridges in `cartridges/` are committed.
5. **Strict public surface:** Root `'@rosswaycaster/funcs'` exports only `extract`, `intent`, `configure`, and `preload`; `'@rosswaycaster/funcs/core'` exports the 9 deterministic helpers.

## Development Workflow

```sh
npm install
npm run build
npm run test:types
npm test
```

### Website development

Run `npm run dev` from this checkout and open the URL it prints (normally
`http://127.0.0.1:4317/`). The server reads the JavaScript modules from `src/`
and reloads open pages when you save changes to the site, source, assets or
cartridges. No build is needed. To preview the packaged modules instead, run
`npm run build` followed by `npm run serve:site` (port 4199).

### Pulling local model weights for tests & the site

```sh
npm run pull:models -- all
```

The default pull includes only Light and intent. Use `all` to exercise Standard and Pro in the standalone `/trainer`. This populates `site/funcs/` (gitignored) with verified base encoders and vocabularies so Playwright site tests and examples run offline:

```sh
npm run test:site
```

### Rebuilding the `#![no_std]` Rust WASM kernels

Requires Rust with the `wasm32-unknown-unknown` target installed (`rustup target add wasm32-unknown-unknown`):

```sh
bash wasm/build.sh
npm test
```

## Pull Requests

- Ensure `npm run build`, `npm run test:types`, and `npm test` all pass.
- Ensure `npm pack --dry-run --json` remains under `140 KB`.
- Add unit tests in `scripts/test.mjs` for any bug fix or behavioral change.
