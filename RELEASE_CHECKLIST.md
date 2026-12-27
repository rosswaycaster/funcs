# Funcs v0.1.1 release checklist

Keep the v0.1.0 npm version, GitHub release and existing model URLs intact.

## Verify the checkout

- [ ] Confirm the package name is `@rosswaycaster/funcs` and the package, lockfile and manifest use 0.1.1.
- [ ] Build the WASM assets with `bash wasm/build.sh` if the kernels changed.
- [ ] Run `npm ci`, `npm run build`, `npm run pull:models -- all`, `npm run test:types`, `npm test` and `npm run test:site`. Check the homepage, Playground, Trainer and docs.
- [ ] Check `npm pack --dry-run --json` for a packed size below 140,000 bytes, no runtime dependencies and no model files, credentials or datasets. Review tracked files individually. Keep base models and vocabularies out of git.

## Stage one distribution for both mirrors

Run these commands from the repository root in fresh output directories.

```sh
node scripts/stage-release-assets.mjs --out release-assets/v0.1.1/assets
node bin/funcs.mjs verify release-assets/v0.1.1/assets
npm pack --pack-destination release-assets/v0.1.1
```

- [ ] Expect 22 files plus the matching manifest and SHA256SUMS.txt in the shared assets directory. Run `shasum -a 256 -c SHA256SUMS.txt` in that directory. Check the four base files, two vocabularies, eleven tiered files and five compatibility copies.
- [ ] Install the tarball in a clean directory and test `pull all --cartridges --source <absolute-path-to-assets> --out ./models`, `verify`, `inspect`, `train init` and `train --tier all --model-dir ./models`. Load the generated files with the installed package.
- [ ] Confirm the scoped package and GitHub and Hugging Face publishing permissions. Review the candidate and obtain release approval before external changes.

## Publish in order after approval

1. Publish the reviewed source commit and create a new GitHub release with tag `v0.1.1`. Attach the files from the shared assets directory, including the flat tier names such as `standard-invoice.func`. Leave v0.1.0 untouched.
2. Upload the same files to `rosswaycaster/funcs-v0.1` on a release branch based on the current model repository. Keep the existing license, include the updated notices and copy `release/huggingface.md` to `README.md`. Review the card and tag the commit `v0.1.1`. Keep the old main paths and files available to deployed clients.
3. Check all new files at the tagged URLs and verify the existing base files and original demos still match their original digests. The CLI uses the v0.1.1 mirrors for the additional extraction cartridges and the original mirrors for unchanged assets. Smoke-test default pulls and fallback from the packed CLI.
4. Publish the exact tested tarball with `npm publish ./release-assets/v0.1.1/rosswaycaster-funcs-0.1.1.tgz --access public`. Test the registry install and Trainer download with a clean app. Update the website after the packages and assets are reachable.

If a mirror fails before npm publication, hold the package and correct staging. After publication, preserve the released files and use a new version for fixes.
