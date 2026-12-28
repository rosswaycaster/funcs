#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to an installed Android NDK}"
case "$(uname -s)" in
  Darwin) host=darwin-x86_64; export LIBCLANG_PATH="${LIBCLANG_PATH:-$(dirname "$(xcrun --find clang)")/../lib}" ;;
  Linux) host=linux-x86_64 ;;
  *) echo "Build on macOS or Linux" >&2; exit 1 ;;
esac
llvm="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/$host"
# QuickJS uses __FILE__ in C. Rust's path remapping only covers Rust sources.
export TARGET_CFLAGS="${TARGET_CFLAGS:-} -ffile-prefix-map=$HOME=/build -ffile-prefix-map=$(pwd -P)=/mobile"
for target in aarch64-linux-android x86_64-linux-android; do
  abi=arm64-v8a
  if [[ "$target" == x86_64* ]]; then abi=x86_64; fi
  key=${target//-/_}
  linker="$llvm/bin/${target}24-clang"
  export "CC_$key=$linker" "AR_$key=$llvm/bin/llvm-ar"
  export "CARGO_TARGET_$(echo "$key" | tr a-z A-Z)_LINKER=$linker"
  export "BINDGEN_EXTRA_CLANG_ARGS_$key=--target=${target}24 --sysroot=$llvm/sysroot"
  export "CARGO_TARGET_$(echo "$key" | tr a-z A-Z)_RUSTFLAGS=--remap-path-prefix=$HOME=/build -C link-arg=-Wl,-z,max-page-size=16384"
  cargo build --locked --manifest-path native/Cargo.toml --target "$target" --lib --release
  mkdir -p "dist/jniLibs/$abi"
  "$llvm/bin/llvm-strip" --strip-unneeded "native/target/$target/release/libfuncs_native.so" -o "dist/jniLibs/$abi/libfuncs_native.so"
done
