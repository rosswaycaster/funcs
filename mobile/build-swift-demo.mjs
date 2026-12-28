// Build a portable, offline starter. Generate the Xcode project here so its
// recipient needs only Xcode and the resulting zip.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

process.chdir(import.meta.dirname)
const { version } = JSON.parse(readFileSync('package.json'))
const models = resolve(process.env.FUNCS_CACHE_DIR || '../site/funcs')
const output = resolve('../release-assets/mobile-v' + version)
const work = mkdtempSync(join(tmpdir(), 'funcs-ios-'))
const app = join(work, 'FuncsDemo')
const pkg = join(app, 'Packages/Funcs')
const assets = join(app, 'funcs')
const mirror = join(work, 'models')
const icon = join(app, 'Assets.xcassets/AppIcon.appiconset')
const zip = 'FuncsDemo-iOS-' + version + '.zip'
try {
  for (const file of ['dist/FuncsNative.xcframework', 'Package.swift', 'ios/FuncsEngine.swift',
    'ios/RCTFuncsMobile.h', 'ios/RCTFuncsMobile.mm', 'LICENSE', 'NOTICES.txt', 'THIRD_PARTY.txt']) {
    cpSync(file, join(pkg, file), { recursive: true })
  }
  for (const file of ['light.base.func', 'ettin.vocab.json', 'intent.base.func', 'minilm6.vocab.txt']) {
    cpSync(join(models, file), join(mirror, file), { dereference: true })
  }
  cpSync('../cartridges/editor.func', join(mirror, 'editor.func'))
  const setup = (...args) => execFileSync(process.execPath, ['bin/funcs-mobile.mjs', ...args], { stdio: 'inherit' })
  setup('setup', '--demo', '--source', mirror, '--out', assets)
  setup('verify', assets)
  cpSync('example/FuncsDemo.swift', join(app, 'FuncsDemo.swift'))
  cpSync('example/project.yml', join(app, 'project.yml'))
  cpSync('../site/brand/icon/app-icon-red-1024.png', join(icon, 'AppIcon.png'))
  const info = { version: 1, author: 'xcode' }
  const images = [{ filename: 'AppIcon.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }]
  writeFileSync(join(icon, 'Contents.json'), JSON.stringify({ images, info }))
  writeFileSync(join(app, 'Assets.xcassets/Contents.json'), JSON.stringify({ info }))
  writeFileSync(join(app, 'README.md'), `# Funcs for iOS ${version}

Open **FuncsDemo.xcodeproj** in Xcode, choose an iPhone simulator running iOS 16 or later and press Run. Try both tabs and tap **Run device checks**. All five checks should pass. The app uses the bundled models offline.

To run on a device, choose your team and a unique bundle identifier in Signing & Capabilities.

## Use Funcs in an existing iOS app

1. Copy the Packages/Funcs folder into your project directory and add it as a local Swift package. Link the Funcs product to your app target.
2. Add the lowercase funcs/ folder as a folder reference in Copy Bundle Resources. Keep its files together.
3. Add \`import Funcs\` and call \`FuncsEngine()\` from the main actor. See FuncsDemo.swift for extraction and command matching. The engine runs inference off the main thread.

You can remove the coffee task and Light files if you only need commands. For extraction only, remove editor.func, intent.base.func and minilm6.vocab.txt. The package includes the license and model and library notices.
`)
  execFileSync('xcodegen', ['generate'], { cwd: app, stdio: 'inherit' })
  rmSync(join(app, 'project.yml'))
  execFileSync('zip', ['-qrX', zip, 'FuncsDemo', '-x', '*/.DS_Store', '*/xcuserdata/*'], { cwd: work })
  mkdirSync(output, { recursive: true })
  cpSync(join(work, zip), join(output, zip))
  console.log('Created ' + join(output, zip))
} finally {
  rmSync(work, { recursive: true, force: true })
}
