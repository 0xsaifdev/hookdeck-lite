import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verify } from './verify.mjs'

// A unique project, database, ports and key keep this worker off the developer queue.
const directory = mkdtempSync(join(tmpdir(), 'hookdeck-smoke-'))
const project = 'hookdeck-smoke-' + randomBytes(8).toString('hex')
const keyFile = join(directory, 'api.env')
function compose(...args) {
  execFileSync('docker', ['compose', '-f', 'compose.yml', '-p', project, ...args], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    stdio: 'inherit',
    env: {
      ...process.env,
      HOOKDECK_ENV_FILE: keyFile,
      HOOKDECK_API_PORT: '33200',
      HOOKDECK_WEB_PORT: '33201',
      HOOKDECK_PG_PORT: '33202',
      HOOKDECK_REDIS_PORT: '33203',
    },
  })
}

writeFileSync(keyFile, 'SOURCE_ENCRYPTION_KEY=' + randomBytes(32).toString('hex'), { mode: 0o600 })
try {
  compose('up', '--build', '--wait', '-d')
  await verify()
} finally {
  try {
    compose('down', '--volumes', '--rmi', 'local')
  } finally {
    rmSync(directory, { recursive: true })
  }
}
