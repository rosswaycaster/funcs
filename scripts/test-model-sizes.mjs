// Keep static marketing copy, accessible fallbacks and the guides aligned
// with the uncompressed files actually installed for each task.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const {models, vocabs, cartridges} = JSON.parse(read('models.manifest.json'))
const format = bytes => (bytes / 1e6).toFixed(1) + ' MB'
const home = read('site/index.html')
const rows = [...home.matchAll(/data-label="Size">([^<]+)/g)].map(match => match[1])
const trainer = read('site/trainer.html')
const docs = ['site/docs.html', 'site/data/demos.mjs', 'GUIDE.md', 'mobile/README.md']
let i = 0
for (const tier of ['light', 'standard', 'pro', 'intent']) {
  const model = models[tier]
  const bytes = model.rawBytes + vocabs[model.vocab].rawBytes
  const totals = new Set(Object.values(cartridges).filter(c => c.base === tier).map(c => format(bytes + c.rawBytes)))
  assert.equal(totals.size, 1, 'Show separate cartridge sizes for ' + tier)
  const [withCartridge] = totals
  if (tier === 'light') assert.ok(home.includes('id="bench-hint">' + withCartridge + ' on first use'))
  const base = format(bytes)
  for (const file of docs) {
    const text = read(file)
    assert.ok(text.includes(base), 'Update ' + tier + ' size in ' + file)
    if (!file.startsWith('site/')) {
      assert.ok(text.includes(withCartridge), 'Update ' + tier + ' total in ' + file)
    }
  }
  if (tier !== 'intent') {
    assert.equal(rows[i++], base)
    assert.equal(rows[i++], withCartridge)
    assert.ok(trainer.includes('value="' + tier + '">' + tier[0].toUpperCase() + tier.slice(1) + ' · ' + base))
  }
}
console.log('Model and cartridge totals match the manifest.')
