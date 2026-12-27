// A swap keeps the current schema. For different schemas, create separate
// extractors. Here each task gets its own schema and the matching Light file.
import { extract } from '@rosswaycaster/funcs'
import { CARTRIDGE_DOMAINS } from '../site/data/demos.mjs'

const tier = 'light'
for (const { file, schema, presets } of CARTRIDGE_DOMAINS) {
  const model = await extract.create(schema, { tier, backend: 'wasm' })
  try {
    await model.swapCartridge(new URL(`../cartridges/${file}`, import.meta.url))
    const result = await model.run(presets[0].text)
    console.log(file, result.status, result.fields)
  } finally {
    model.dispose()
  }
}
