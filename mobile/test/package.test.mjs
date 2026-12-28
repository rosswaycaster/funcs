import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

test('the npm artifact contains both native hosts and no staged models or training data', () => {
  const [pkg] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--silent', '--ignore-scripts']))
  const files = new Set(pkg.files.map(f => f.path))
  for (const path of [
    'android/src/main/consumer-rules.pro', 'THIRD_PARTY.txt',
    'bin/funcs-mobile.mjs', 'models.manifest.json', 'example/App.tsx', 'example/FuncsDemo.swift',
    'example/coffee/models.manifest.json', 'example/coffee/coffee.mobile.json', 'example/coffee/light-coffee.func',
    'dist/index.js', 'dist/intent-head.mjs', 'dist/index.d.ts', 'dist/shared.d.ts', 'dist/core.d.ts',
    'specs/NativeFuncsMobile.ts', 'FuncsMobile.podspec', 'Package.swift', 'ios/FuncsEngine.swift', 'ios/RCTFuncsMobile.mm',
    'android/build.gradle', 'android/src/main/java/com/rosswaycaster/funcs/FuncsEngine.kt',
    'android/src/main/java/com/rosswaycaster/funcs/FuncsMobilePackage.kt',
    'android/src/main/java/com/rosswaycaster/funcs/FuncsMobileModule.kt'
  ]) assert.ok(files.has(path), 'Missing ' + path)
  // Host-only CI doesn't cross-compile both platforms. Check any built slices.
  for (const [directory, paths] of Object.entries({
    'dist/FuncsNative.xcframework': ['Info.plist', 'ios-arm64/libfuncs_native.a',
      'ios-arm64/Headers/module.modulemap', 'ios-arm64_x86_64-simulator/libfuncs_native.a'],
    'dist/jniLibs': ['arm64-v8a/libfuncs_native.so', 'x86_64/libfuncs_native.so']
  })) {
    if (existsSync(directory)) for (const path of paths) assert.ok(files.has(directory + '/' + path), path)
  }
  for (const file of files) {
    assert.doesNotMatch(file, /\.(html|wasm)$|policy\.js$/)
    if (['example/coffee/coffee.mobile.json', 'example/coffee/light-coffee.func'].includes(file)) continue
    assert.doesNotMatch(file, /\.func$|\.vocab\.|\.mobile\.json$|report\.json$|^dist\/funcs\//)
  }
})

test('the embedded policy has no browser or WASM runtime', () => {
  assert.doesNotMatch(readFileSync('dist/policy.js', 'utf8'), /WebAssembly|\.wasm\b|document\.|window\./)
})
