import { intent } from '@rosswaycaster/funcs'

const commands = [
  { id: 'duplicate_selection', label: 'Duplicate Selection' },
  { id: 'flatten_image', label: 'Flatten Image', disabled: true },
  { id: 'delete_selection', label: 'Delete Selection' }
]
const cartridge = new URL('../cartridges/intent-editor.func', import.meta.url)
const palette = await intent.create(commands, { cartridge, escalateBelow: 0.6 })

let savedMemory
try {
  await palette.learn('nuke this frame', 'delete_selection')
  savedMemory = palette.exportMemory()
} finally {
  palette.dispose()
}

// Restore the saved bytes in a new palette and check the match.
const restored = await intent.create(commands, { cartridge, escalateBelow: 0.6 })
try {
  await restored.loadMemory(savedMemory)
  const match = await restored.run('nuke this frame')
  console.log('Recalled:', match.status, match.id, match.value, `(${savedMemory.byteLength} B)`)
} finally {
  restored.dispose()
}
