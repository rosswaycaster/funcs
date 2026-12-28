// Both npm packages ship together. Model mirrors and native source tags can
// keep their original versions when the underlying assets haven't changed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MANIFEST } from '../src/models.mjs'

const read = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'))
const { version } = read('package.json')
assert.ok(version, 'Missing release version')
const packages = new Map([
  ['', '@rosswaycaster/funcs'],
  ['mobile/', '@rosswaycaster/funcs-react-native']
])
for (const [dir, name] of packages) {
  const pkg = read(dir + 'package.json')
  const lock = read(dir + 'package-lock.json')
  for (const [file, meta] of [['package.json', pkg], ['package-lock.json', lock], ['package-lock.json root', lock.packages['']]]) {
    assert.equal(meta.name, name, dir + file)
    assert.equal(meta.version, version, dir + file + ' must match the JavaScript package version')
  }
}
assert.equal(read('models.manifest.json').version, version, 'models.manifest.json')
assert.equal(MANIFEST.version, version, 'src/models.mjs')

if (process.argv.includes('--registry')) {
  for (const name of packages.values()) {
    const response = await fetch('https://registry.npmjs.org/' + name + '/latest', { signal: AbortSignal.timeout(15000) })
    assert.ok(response.ok, name + ' returned ' + response.status)
    const latest = await response.json()
    assert.equal(latest.name, name)
    assert.equal(latest.version, version, name + '@latest')
  }
}
console.error('JavaScript and React Native versions match at ' + version + (process.argv.includes('--registry') ? ' locally and on npm.' : '.'))
