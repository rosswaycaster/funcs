# Build the mobile release

Use the [app guide](README.md) to consume a built package. The toolchains below are for maintainers who build the release artifacts.

## Prepare a Mac

Use Node.js 24+, Xcode with an iOS SDK and a simulator, XcodeGen, rustup and Android NDK r28c. Set `ANDROID_NDK_HOME` to the NDK directory containing `toolchains/`. The package builds both Apple simulator architectures, arm64 iPhones and two Android ABIs. Use a clean checkout with the intended runtime, manifest, licenses and demo cartridge.

From the repository root, install dependencies and pull the verified test models.

```sh
export PATH="$HOME/.cargo/bin:$PATH"
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios \
  aarch64-linux-android x86_64-linux-android
npm ci
npm run build
npm run pull:models -- all
export FUNCS_CACHE_DIR="$PWD/site/funcs"
cd mobile
npm ci
npm test
../node_modules/.bin/tsc --noEmit --strict --target es2022 --moduleResolution bundler --module esnext dist/index.d.ts
```

Confirm the tests ran without skips, including native and WebAssembly agreement and the demo. To refresh the coffee task, use the root CLI to train `examples/training/coffee.json` for Light in a fresh output directory. Update only the schema, cartridge and task manifest in `example/coffee/`.

## Build the release files

Run in `mobile/`. The prepack script builds the JS client, iOS framework and Android libraries and checks that each slice contains the current runtime. It checks the demo and tests the package contents and setup CLI. The Xcode demo includes the same iOS framework and adds the two demo models. The standalone Android archive uses a JDK with `jar --date`, Kotlin/JVM 1.9.20+ on PATH (or `KOTLINC`) and platform 37 in `ANDROID_HOME` (or `ANDROID_JAR` set to an android.jar path).

```sh
version=$(node -p 'require("./package.json").version')
out="../release-assets/mobile-v$version"
mkdir -p "$out"
npm pack --pack-destination "$out"
npm run demo:ios
npm run aar
(cd "$out" && shasum -a 256 *.tgz *.zip *.aar > SHA256SUMS.txt && shasum -a 256 -c SHA256SUMS.txt)
```

Review the archives for unintentional files. The package should contain neither base model weights nor training data. The demo zip includes verified weights, vocabularies, demo cartridges, notices and a local Swift package. Keep local signing settings, private examples and user corrections out of both archives.

## Check the consumer experience

1. Install the tarball into a fresh React Native app with the New Architecture. Run `npx funcs-mobile setup --demo` twice, then `npx funcs-mobile verify`. Test a Trainer download and a CLI training directory with `--task`.
2. Install pods and build a Release iOS app. Test an Android Release app on a supported 64-bit target as well. Verify normal and disabled commands, extraction and disposal. Remove a cartridge and verify the next build drops it. Check that no private corrections are present in either app.
3. Unzip the demo outside the repository. Open the project and run it on a simulator and on a provisioned iPhone with a unique bundle identifier. Tap **Run device checks**. Expect all five checks to pass. The optional launch argument `--self-test` runs the fixed cases and writes `Documents/checks.json`. Verify the timestamp and app build before accepting a result.
4. Record platform versions, checks and any gaps. Keep both npm versions synchronized using the [paired release checklist](../RELEASE_CHECKLIST.md). For an approved release, use the tag `mobile-v<version>`, attach the verified files and publish the exact tested tarball under the mobile package name. Verify setup from a fresh registry install before announcing it.
