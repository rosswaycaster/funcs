# Security Policy

## Reporting a Vulnerability

If you discover a security issue in `funcs` (such as integrity bypass, prototype pollution, unsafe binary parsing, or WASM memory safety bugs), please **do not** open a public issue.

Instead, report it privately via GitHub Security Advisories on `https://github.com/rosswaycaster/funcs/security/advisories/new` with:

- Affected package version and runtime (browser, Node.js, React Native, Swift or Kotlin)
- Minimal reproduction steps or malformed `.func` / `.mem.func` test case
- Expected vs. observed behavior

We aim to acknowledge reports within 48 hours and publish a fix promptly.

## Integrity & Sandboxing Model

- **Model files.** The JavaScript runtime checks built-in models, vocabularies and named cartridges against the SHA-256 digests in [the manifest](models.manifest.json). If you supply a custom cartridge by URL, path or bytes, verify its origin and integrity before loading it.
- **Local inference.** Browser and Node.js apps may download files on first use. Funcs processes input locally. Mobile setup bundles model assets into the app.
- **Safe schema & binary parsing:** Extraction rejects `__proto__`, `constructor`, and `prototype` keys, validates UTF-16 span bounds, and rejects malformed or norm-violating `.mem.func` buffers.
