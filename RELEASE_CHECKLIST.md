# Funcs v0.1.0 Release Checklist

Run every step inside `/Users/rosswaycaster/Projects/funcs-v01` before publishing or pushing tags.

## 1. Automated Quality & Size Gates

- [ ] `bash wasm/build.sh` builds `assets/fnc2_kernel.wasm` and `assets/plato112_learn.wasm` with `0` host imports.
- [ ] `npm run build` compiles `src/*.mjs` → `dist/*.mjs` cleanly.
- [ ] `npm run test:types` passes real `tsc --noEmit` and export parity checks (`'funcs'` and `'funcs/core'`).
- [ ] `npm test` passes all unit, binary codec, 2-mirror failover, tamper rejection, CLI, and example checks.
- [ ] `npm run test:site` passes Playwright Chromium verification across `/`, `/playground`, and `/docs` at `1280×900`, `390×844`, and `320×700`.
- [ ] `npm pack --dry-run --json` reports `size < 140000` bytes (`< 140 KB`), `"dependencies": {}`, and excludes `src/`, `wasm/`, `site/`, `examples/`, `cartridges/`, and all base weights/vocabs.
- [ ] `git status` confirms no multi-MB weights are tracked (total git-tracked repo `< 2 MB`).

## 2. Stage & Verify Release Assets

```sh
node scripts/stage-release-assets.mjs --out ./release-assets
```

Verify `./release-assets/` contains:
- `models.manifest.json`
- `light.base.func`, `standard.base.func`, `pro.base.func`, `intent.base.func`
- `ettin.vocab.json`, `minilm6.vocab.txt`
- `booking.func`, `invoice.func`, `support.func`, `editor.func`, `commerce.func`

Every file's SHA-256 and CRC32 must match `models.manifest.json`.

## 3. Upload to Both Permanent Mirrors (Before `npm publish`)

1. **Primary CDN (Browser + Node — Hugging Face Hub):** upload `release-assets/*` to `https://huggingface.co/funcs-com/funcs-v0.1/`.
2. **Mirror (Node / CLI + Permanent Repo Archive — GitHub Releases):** create tag `v0.1.0` and attach `release-assets/*` at `https://github.com/rosswaycaster/funcs/releases/download/v0.1.0/`.

## 4. Publish npm Package

- [ ] Smoke-test `npx funcs pull light --out /tmp/funcs-smoke` against live mirrors.
- [ ] Run `npm publish --access public`.
