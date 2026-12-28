// The three boundary checkpoints share Reader tokenizers but have separate hashes.
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { compactModels } from '../src/compact-manifest.mjs'
import { sha256Hex } from '../src/utils.mjs'

const root = process.argv[2] ?? '.local-models/compact/shared'
const target = process.argv[3] ?? 'assets/compact-v1'
for (const [tier, files] of Object.entries(compactModels)) {
  const folder = resolve(target, tier)
  await mkdir(folder, { recursive: true })
  for (const [name, hash] of Object.entries(files)) {
    const bytes = await readFile(resolve(root, tier, name)).catch((e) => {
      if (name !== 'tokenizer.json' || e.code !== 'ENOENT') throw e
      return readFile(resolve('assets/reader-v1', tier, name))
    })
    if ((await sha256Hex(bytes)) !== hash) throw Error('Wrong Compact asset: ' + tier + '/' + name)
    await writeFile(resolve(folder, name), bytes)
  }
  console.log('Staged Compact', tier)
}
