// Run after building both native platforms. Ordinary host CI may have neither.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'

process.chdir(import.meta.dirname)
const policy = readFileSync('dist/policy.js')
assert.ok(policy.length > 0)
const root = 'dist/FuncsNative.xcframework/'
for (const [path, copies] of [
  [root + 'ios-arm64/libfuncs_native.a', 1],
  [root + 'ios-arm64_x86_64-simulator/libfuncs_native.a', 2],
  ['dist/jniLibs/arm64-v8a/libfuncs_native.so', 1],
  ['dist/jniLibs/x86_64/libfuncs_native.so', 1]
]) {
  const bytes = readFileSync(path)
  if (homedir().length > 1) assert.ok(!bytes.includes(homedir() + '/'), 'Local build path in ' + path)
  let offset = 0
  for (let i = 0; i < copies; i++) {
    const position = bytes.indexOf(policy, offset)
    assert.ok(position >= 0, 'Missing or stale embedded runtime in ' + path + '. Rebuild native libraries.')
    offset = position + policy.length
  }
  console.log('Checked ' + path)
}
assert.deepEqual(readFileSync('models.manifest.json'), readFileSync('../models.manifest.json'))
const { cartridges } = JSON.parse(readFileSync('example/coffee/models.manifest.json'))
const coffee = readFileSync('example/coffee/' + cartridges.light.file)
assert.equal(createHash('sha256').update(coffee).digest('hex'), cartridges.light.sha256)
execFileSync(process.execPath, ['--test', 'test/package.test.mjs', 'test/setup.test.mjs'], {stdio: 'inherit'})
