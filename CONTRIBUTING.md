# Contributing to Funcs

For product usage and runnable examples, see the [developer guide](GUIDE.md). For mobile development, see the [React Native, Swift and Kotlin guide](mobile/README.md) and [mobile build and release checks](mobile/RELEASING.md).

## Start from a fresh checkout

Use Node.js 24 or later. Build the runtime and CLI before downloading the models.

```sh
npm ci
npm run build
npm run pull:models -- all
npm run test:types
npm run test:intent
npm test
```

The model pull writes verified files to `site/funcs/`. Without `all`, it downloads only Light and intent. The full local tests use real model files. CI can skip those checks when weights are absent.

## Work on the site

Run `npm run dev` and open the URL it prints, normally http://127.0.0.1:4317/. This server reads `src/` and reloads the page when you edit the site, source, assets or cartridges.

The browser tests use Python 3.12, uv and Playwright. Prime the offline runner once. Set `FUNCS_CHROME_PATH` to a Chrome executable, use the standard macOS Chrome installation, or install Playwright Chromium with the optional second command.

```sh
uv run --python 3.12 --with playwright python -c "import playwright"
uv run --python 3.12 --with playwright playwright install chromium
```

Run these checks in sequence. The npm package check creates a compact build that omits internal exports used by the site and local Hybrid training. Rebuild before serving the site or running local Trainer tests. Restart the dev server after changing the API data in `site/data/demos.mjs` so it regenerates the static pages.

```sh
npm run build
node scripts/test-search.mjs
npm run test:site
node scripts/stage-site.mjs
```

To inspect the built modules, run `npm run serve:site` (port 4199). The production build copies public files to `.site-build/`. Add new browser assets to the list in `scripts/stage-site.mjs` and test their routes in `scripts/test-site.py`. Keep local models, training data, generated kits and experiments out of the public build.

## Before a pull request

- Keep the root API limited to `extract`, `intent`, `configure` and `preload`. The nine deterministic helpers live in `@rosswaycaster/funcs/core` and the prebuilt extraction schemas in `@rosswaycaster/funcs/schemas`.
- Keep the runtime dependency-free and browser-safe. Load Node-specific APIs lazily. Edit `src/`, `types/` and `bin/src/` directly. The build generates `dist/` and `bin/dist/`.
- Add regression coverage and run the checks above. For a kernel change, install the Rust target with `rustup target add wasm32-unknown-unknown` and run `bash wasm/build.sh` before testing.
- Check that `npm pack --dry-run --json` stays below 150,000 bytes. Keep base weights and vocabularies out of Git. Only the small demo cartridges belong in `cartridges/`.
