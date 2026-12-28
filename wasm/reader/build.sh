#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="$HOME/.cargo/bin:$PATH"
for pair in kernel:reader fit:reader_fit; do
  "${RUSTC:-rustc}" --edition=2021 --crate-type=cdylib --target wasm32-unknown-unknown \
    -C opt-level=3 -C target-feature=+simd128 -C panic=abort -C strip=symbols \
    -C link-arg=--export=__heap_base "${pair%:*}.rs" -o "../../assets/${pair#*:}.wasm"
done
