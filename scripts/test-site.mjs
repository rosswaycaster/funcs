import { spawnSync } from 'node:child_process'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const res = spawnSync(
  'uv',
  ['run', '--offline', '--python', '3.12', '--with', 'playwright', 'python', 'scripts/test-site.py'],
  { cwd: root, stdio: 'inherit' }
)
process.exit(res.status ?? 1)
