import { build } from 'esbuild'
import { copyFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
mkdirSync('dist', { recursive: true })
for (const name of ['LICENSE', 'NOTICES.txt', 'models.manifest.json']) copyFileSync('../' + name, name)
copyFileSync('../site/data/schemas.mjs', 'dist/schemas.mjs')
copyFileSync('../types/index.d.ts', 'dist/shared.d.ts')
copyFileSync('../types/core.d.ts', 'dist/core.d.ts')
copyFileSync('src/index.d.ts', 'dist/index.d.ts')

await build({
  absWorkingDir: process.cwd(), entryPoints: ['src/index.js'], outfile: 'dist/index.js', bundle: true, format: 'cjs',
  external: ['react-native'], target: 'es2020'
})
await build({
  absWorkingDir: process.cwd(), entryPoints: ['src/runtime.js'], bundle: true, format: 'iife', minify: true,
  define: { 'import.meta.funcsNative': 'true', 'import.meta.funcsCompact': 'true', 'import.meta.url': 'undefined' },
  target: 'es2022', outfile: 'dist/policy.js'
})
