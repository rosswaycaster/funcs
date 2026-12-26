# Security Policy

## Reporting a Vulnerability

If you discover a security issue in `funcs` (such as integrity bypass, prototype pollution, unsafe binary parsing, or WASM memory safety bugs), please **do not** open a public issue.

Instead, report it privately via GitHub Security Advisories on `https://github.com/rosswaycaster/funcs/security/advisories/new` with:

- Affected version and runtime (Browser WebGPU/WASM or Node version)
- Minimal reproduction steps or malformed `.func` / `.mem.func` test case
- Expected vs. observed behavior

We aim to acknowledge reports within 48 hours and publish a fix promptly.

## Integrity & Sandboxing Model

- **Cryptographic verification:** All downloaded `.base.func` encoders, `.func` cartridges, and vocabularies are verified against pinned SHA-256 digests (and CRC32 header checksums for `.base.func` and `.mem.func` artifacts) before caching or execution.
- **Zero network inference:** Inference runs 100% locally in Browser WebGPU, `#![no_std]` Rust WASM (compiled with `0` host imports), or Node `>= 24`.
- **Safe schema & binary parsing:** Extraction rejects `__proto__`, `constructor`, and `prototype` keys, validates UTF-16 span bounds, and rejects malformed or norm-violating `.mem.func` buffers.
