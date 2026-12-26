import { randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

const file = new URL('../.env', import.meta.url)
const current = parseEnv(readFileSync(file, 'utf8'))
chmodSync(file, 0o600)
if (current.SOURCE_ENCRYPTION_KEY) {
  console.log('Keeping the existing source encryption key.')
} else {
  appendFileSync(file, '\nSOURCE_ENCRYPTION_KEY=' + randomBytes(32).toString('hex') + '\n')
  console.log('Generated the local source encryption key in apps/api/.env.')
}
