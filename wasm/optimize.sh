#!/bin/sh
# Only Rust rebuilds need Binaryen. npm consumers use the checked-in kernels.
set -eu
npx --yes --package=binaryen@134.0.0 wasm-opt --enable-bulk-memory --enable-simd \
  --enable-nontrapping-float-to-int -O3 "$1" -o "$2"
