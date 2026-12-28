#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export LIBCLANG_PATH="${LIBCLANG_PATH:-$(dirname "$(xcrun --find clang)")/../lib}"
export IPHONEOS_DEPLOYMENT_TARGET=15.1
for target in aarch64-apple-ios-sim aarch64-apple-ios x86_64-apple-ios; do
  sdk=iphonesimulator
  case "$target" in
    aarch64-apple-ios-sim) triple=arm64-apple-ios15.1-simulator ;;
    aarch64-apple-ios) sdk=iphoneos; triple=arm64-apple-ios15.1 ;;
    x86_64-apple-ios) triple=x86_64-apple-ios15.1-simulator ;;
  esac
  export "BINDGEN_EXTRA_CLANG_ARGS_${target//-/_}=-isysroot $(xcrun --sdk "$sdk" --show-sdk-path) -target $triple"
  export "CARGO_TARGET_$(echo "$target" | tr 'a-z-' 'A-Z_')_RUSTFLAGS=--remap-path-prefix=$HOME=/build"
  cargo build --locked --manifest-path native/Cargo.toml --target "$target" --lib --release
done
mkdir -p native/target/simulator
xcrun lipo -create native/target/{aarch64-apple-ios-sim,x86_64-apple-ios}/release/libfuncs_native.a \
  -output native/target/simulator/libfuncs_native.a
node -e "require('node:fs').rmSync('dist/FuncsNative.xcframework',{recursive:true,force:true})"
xcodebuild -create-xcframework \
  -library "$PWD/native/target/aarch64-apple-ios/release/libfuncs_native.a" -headers "$PWD/native/include" \
  -library "$PWD/native/target/simulator/libfuncs_native.a" -headers "$PWD/native/include" \
  -output "$PWD/dist/FuncsNative.xcframework"
