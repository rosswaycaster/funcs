import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { readers } from '../src/reader-manifest.mjs'
import { sha256Hex } from '../src/utils.mjs'

const source = process.argv[2] || '.local-models/roles80/web'
const root = resolve(process.argv[3] || 'assets/reader-v1')
for (const [tier, files] of Object.entries(readers)) {
  await mkdir(resolve(root, tier), { recursive: true })
  for (const [name, hash] of Object.entries(files)) {
    const data = await readFile(resolve(source, tier, name))
    if ((await sha256Hex(data)) !== hash) throw Error('Wrong reader file: ' + tier + '/' + name)
    await writeFile(resolve(root, tier, name), data)
  }
  console.log('Staged', tier)
}
