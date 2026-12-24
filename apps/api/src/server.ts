import { Redis } from 'ioredis'
import { sql } from 'kysely'
import { z } from 'zod'
import { buildApp } from './app.ts'
import { createDatabase } from './db.ts'

const config = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
}).parse(process.env)

const db = createDatabase(config.DATABASE_URL)
const redis = new Redis(config.REDIS_URL, {
  enableOfflineQueue: false,
  commandTimeout: 2000,
})
const app = buildApp(async () => {
  await Promise.all([sql`select 1`.execute(db), redis.ping()])
}, true, { db, redis, secure: process.env.NODE_ENV !== 'development' })

redis.on('error', err => app.log.warn({ err }, 'Redis connection failed'))
app.addHook('onClose', async () => {
  redis.disconnect()
  await db.destroy()
})

try {
  await app.listen({ port: config.PORT, host: '127.0.0.1' })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => void app.close())
  }
} catch (err) {
  app.log.error(err)
  await app.close()
  process.exitCode = 1
}
