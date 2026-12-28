// Production serves only these pages, their browser dependencies and the
// verified demo cartridges. Base models load from the configured mirrors.
import { pages, crawlFiles, renderPage } from './site-pages.mjs'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const modules = [
  'index', 'core', 'extract', 'extract-neural', 'extract-recovery', 'extract-invoice', 'semantic', 'cartridge',
  'models', 'fmem', 'fnc2', 'guard', 'pltc-v2', 'utils', 'webgpu',
  'intent-example', 'intent-head', 'train-intent', 'train', 'train-adapter', 'train-task',
  // The shared cartridge parser uses these metadata modules.
  'reader-cartridge', 'reader-manifest', 'compact-manifest'
]
const files = [
  'site/styles.css', 'site/home.css', 'site/playground.css', 'site/trainer.css', 'site/docs.css',
  'site/pages/home.mjs', 'site/pages/playground.mjs', 'site/pages/playground-fields.mjs',
  'site/pages/trainer.mjs', 'site/pages/trainer-worker.mjs', 'site/pages/docs.mjs',
  'site/data/demos.mjs', 'site/data/schemas.mjs', 'site/lib/ui.mjs',
  'site/brand/tokens.css', 'site/brand/og-image.png', 'site/brand/icon/favicon.svg',
  'site/brand/fonts/GoogleSansFlex-Latin.ttf', 'site/brand/fonts/OFL.txt',
  'site/brand/logo/funcs-logo.svg', 'site/brand/logo/funcs-logo-on-dark.svg',
  'site/brand/mark/funcs-mark.svg',
  'site/art/device.svg', 'site/art/package.svg', 'site/art/source.svg',
  'assets/fnc2_kernel.wasm', 'assets/plato112_learn.wasm',
  'models.manifest.json', ...modules.map(name => `dist/${name}.mjs`)
]

export function stageSite(output) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'models.manifest.json'), 'utf8'))
  const generated = new Map(crawlFiles)
  for (const [route, dest] of pages) {
    const file = route.startsWith('/docs/') ? 'site/docs.html' : dest
    generated.set(dest, renderPage(route, fs.readFileSync(path.join(root, file), 'utf8')))
  }
  const allowed = new Set([...files, ...generated.keys()])
  for (const { file, sha256 } of Object.values(manifest.cartridges)) {
    if (!/^[a-z0-9-]+\.func$/.test(file)) throw Error('Unexpected cartridge name: ' + file)
    const relative = 'cartridges/' + file
    const data = fs.readFileSync(path.join(root, relative))
    if (createHash('sha256').update(data).digest('hex') !== sha256) {
      throw Error('Demo cartridge checksum mismatch: ' + file)
    }
    allowed.add(relative)
  }

  // Never clean an arbitrary directory or serve leftovers from an earlier build.
  if (fs.existsSync(output)) {
    if (!fs.lstatSync(output).isDirectory()) throw Error('Expected a build directory: ' + output)
    for (const entry of fs.readdirSync(output, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue
      const name = path.relative(output, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')
      if (!entry.isFile() || !allowed.has(name)) throw Error('Unexpected file in site build: ' + name)
    }
  }
  for (const relative of allowed) {
    const dest = path.join(output, relative)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    if (generated.has(relative)) {
      fs.writeFileSync(dest, generated.get(relative))
    } else {
      const source = path.join(root, relative)
      if (fs.realpathSync(source) !== source) throw Error('Unexpected symlink: ' + relative)
      fs.copyFileSync(source, dest)
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) stageSite(path.join(root, '.site-build'))
