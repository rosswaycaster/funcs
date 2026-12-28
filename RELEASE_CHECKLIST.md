# Publish Funcs across all channels

Publish `@rosswaycaster/funcs` and `@rosswaycaster/funcs-react-native` at the same version, even when only one runtime changes.

1. Update both package versions and lockfiles, the top-level version in `models.manifest.json`, and `MANIFEST.version` in `src/models.mjs`. Run `node scripts/check-release-versions.mjs`. CI and both prepack scripts also check these versions. Keep URLs for unchanged assets intact. When rebuilding native code, update the podspec source tag to the matching native source.
2. Use the same reviewed checkout for both packages and the production site. Run the JS and mobile tests with model assets available, check types, build the site, run `node scripts/test-search.mjs` and `npm run test:site`, then stage it with `node scripts/stage-site.mjs`. Verify the embedded native runtime with `npm run check:release --prefix mobile`.
3. Pack and inspect both tarballs. Check that the JavaScript tarball is below 150,000 bytes and contains no model weights. Install them together in an empty app. From the app run `npx funcs pull light intent --cartridges --out ./models`, `npx funcs-mobile setup --demo` and `npx funcs-mobile verify`. From the repo run `node scripts/check-package-parity.mjs /path/to/app /path/to/app/models`. Recheck the benchmark results with matching tiers, schemas and cartridges.
4. Update the release notes, mobile download links and `release/huggingface.md`. Stage a complete snapshot with `node scripts/stage-release-assets.mjs --out <fresh-directory>` and verify the checksums. Build the Swift demo ZIP and Kotlin AAR per [mobile/RELEASING.md](mobile/RELEASING.md). Test the CLI and Trainer mobile downloads for both fields and commands. Record any skipped device checks.
5. With release authorization, tag the reviewed commit as `vX.Y.Z` and `mobile-vX.Y.Z`. Push the tags first if pushing main deploys the site. Publish two GitHub releases. Attach the JS tarball, model snapshot, manifest and checksums to the main release. Attach the mobile tarball, demo ZIP, AAR and checksums to the mobile release. Make the main release latest.
6. Publish the identical model snapshot, notices, license and model card to `rosswaycaster/funcs-v0.1` on Hugging Face. Preserve older paths and tag the revision `vX.Y.Z`, even if only metadata changed. Check both tagged mirrors and mobile downloads against the staged bytes before npm promotion.
7. Publish the tested tarballs with `npm publish <tarball> --access public --tag candidate`. Install both exact versions in a fresh project with an empty cache. Compare lockfile integrity with the local tarballs. Promote both to `latest` only after both pass. If one step fails, inspect public state and resume missing steps without replacing any published version.
8. Run `node scripts/check-release-versions.mjs --registry` and repeat step 3 with fresh unpinned installs. Push the same commit to main. Verify GitHub CI, production files, the homepage, docs, Playground and both Trainer downloads on funcs.com. Load the live mobile tasks with the published package and compare results with the CLI. Record the commit, public links, artifact hashes and test results.

# Archived checklist for Funcs v0.1.1

This checklist records the v0.1.1 release. Use a new version for future releases and keep existing package versions, tags and model URLs intact.

## Verify the checkout

- [ ] Confirm the package name is `@rosswaycaster/funcs` and the package, lockfile and manifest use 0.1.1.
- [ ] Build the WASM assets with `bash wasm/build.sh` if the kernels changed.
- [ ] Run `npm ci`, `npm run build`, `npm run pull:models -- all`, `npm run test:types`, `npm test`, then `npm run build`, `npm run test:site` and `node scripts/stage-site.mjs`. Check the homepage, Playground, Trainer and docs.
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
