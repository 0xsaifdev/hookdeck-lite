import { Redis } from 'ioredis'
import { sql } from 'kysely'
import { z } from 'zod'
import { buildApp } from './app.ts'
import { createDatabase } from './db.ts'

const config = z.object({
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  HOST: z.enum(['127.0.0.1', '0.0.0.0']).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  SOURCE_ENCRYPTION_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/, 'Run pnpm sources:key for local development'),
  INGEST_BASE_URL: z.url({ protocol: /^https?$/ }).refine(value => {
    const url = new URL(value)
    return !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
  }, 'Use a public origin without credentials or a path').optional(),
}).parse(process.env)

const db = createDatabase(config.DATABASE_URL)
const redis = new Redis(config.REDIS_URL, {
  enableOfflineQueue: false,
  commandTimeout: 2000,
})
const app = buildApp(async () => {
  await Promise.all([sql`select 1`.execute(db), redis.ping()])
}, true, {
  db, redis, secure: process.env.NODE_ENV !== 'development',
  allowHttpDestinations: process.env.NODE_ENV === 'development',
  sources: {
    encryptionKey: Buffer.from(config.SOURCE_ENCRYPTION_KEY, 'hex'),
    ingestBaseUrl: config.INGEST_BASE_URL ?? 'http://127.0.0.1:' + config.PORT,
  },
}, config.TRUST_PROXY === 'true')

redis.on('error', err => app.log.warn({ err }, 'Redis connection failed'))
app.addHook('onClose', async () => {
  redis.disconnect()
  await db.destroy()
})

try {
  await app.listen({ port: config.PORT, host: config.HOST })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => void app.close())
  }
} catch (err) {
  app.log.error(err)
  await app.close()
  process.exitCode = 1
}
