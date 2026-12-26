import { existsSync } from 'node:fs'
import { loadEnvFile } from 'node:process'
import { defineConfig } from 'vitest/config'

const env = new URL('./.env.test', import.meta.url)
if (existsSync(env)) loadEnvFile(env)

export default defineConfig({
  test: {
    // Kysely inspects the catalog while the migration suite drops tables.
    fileParallelism: false,
  },
})
