#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="${HOME}/.cargo/bin:/opt/homebrew/bin:${PATH}"
export RUSTFLAGS="-C target-feature=+simd128"

mkdir -p "${ROOT_DIR}/assets"

echo "Building fnc2-kernel (wasm32-unknown-unknown, simd128, opt-level=s)..."
cargo build \
  --manifest-path "${ROOT_DIR}/wasm/fnc2-kernel/Cargo.toml" \
  --release \
  --target wasm32-unknown-unknown

echo "Building learn-kernel (wasm32-unknown-unknown, simd128, opt-level=s)..."
cargo build \
  --manifest-path "${ROOT_DIR}/wasm/learn-kernel/Cargo.toml" \
  --release \
  --target wasm32-unknown-unknown

"${ROOT_DIR}/wasm/optimize.sh" "${ROOT_DIR}/wasm/fnc2-kernel/target/wasm32-unknown-unknown/release/fnc2_kernel.wasm" \
   "${ROOT_DIR}/assets/fnc2_kernel.wasm"
cp "${ROOT_DIR}/wasm/learn-kernel/target/wasm32-unknown-unknown/release/plato112_learn.wasm" \
   "${ROOT_DIR}/assets/plato112_learn.wasm"

node --input-type=module - "${ROOT_DIR}/assets/fnc2_kernel.wasm" "${ROOT_DIR}/assets/plato112_learn.wasm" <<'NODE'
import fs from 'node:fs';
import zlib from 'node:zlib';

const expectedExports = {
  'fnc2_kernel.wasm': [
    'memory',
    'fnc2_alloc',
    'fnc2_free',
    'fnc2_init',
    'fnc2_decide',
    'fnc2_embed',
    'fnc2_forward_tokens',
    'fnc2_extract_spans',
    'fnc2_load_cartridge',
    'fnc2_unload_cartridge',
    'fnc2_cartridge_active',
    'fnc2_hidden_dim',
    'fnc2_verify_golden',
    'fnc2_last_golden_diff',
  ],
  'plato112_learn.wasm': [
    'memory',
    'mem_alloc',
    'mem_free',
    'learn_init',
    'learn_reset',
    'learn_dim',
    'learn_state_ptr',
    'learn_step_eq822',
    'learn_step_hebbian',
    'learn_step_deltanet',
    'learn_query',
  ],
};

for (const filePath of process.argv.slice(2)) {
  const bytes = fs.readFileSync(filePath);
  const mod = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length !== 0) {
    console.error(`ERROR: ${filePath} has ${imports.length} host imports:`, imports);
    process.exit(1);
  }
  const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
  const baseName = filePath.split('/').pop();
  const required = expectedExports[baseName] || [];
  const missing = required.filter((name) => !exports.includes(name));
  if (missing.length > 0) {
    console.error(`ERROR: ${filePath} missing expected exports:`, missing);
    process.exit(1);
  }
  const gz = zlib.gzipSync(bytes, { level: 9 });
  console.log(
    `${baseName}: raw=${bytes.length} B, gzip9=${gz.length} B, imports=${imports.length}, exports=[${exports.join(', ')}]`
  );
}
NODE
