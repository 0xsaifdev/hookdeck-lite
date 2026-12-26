import { Redis } from 'ioredis'
import { sql } from 'kysely'
import { createDatabase } from '../../src/db.ts'

function testUrl(name: 'TEST_DATABASE_URL' | 'TEST_REDIS_URL', protocols: string[]) {
  const value = process.env[name]
  if (!value || !URL.canParse(value) || !protocols.includes(new URL(value).protocol)) {
    throw new Error(`Missing or invalid ${name}. Copy apps/api/.env.test.example to apps/api/.env.test or export ${name}.`)
  }
  return new URL(value)
}

export async function testDatabase(schema: string) {
  const url = testUrl('TEST_DATABASE_URL', ['postgres:', 'postgresql:'])
  const admin = createDatabase(url.href)
  try {
    await sql`select 1`.execute(admin)
  } catch {
    await admin.destroy()
    throw new Error('Cannot connect to test PostgreSQL. Run pnpm services:up and check TEST_DATABASE_URL in apps/api/.env.test.')
  }
  url.searchParams.set('options', '-c search_path=' + schema)
  return { admin, db: createDatabase(url.href) }
}

export async function testRedis(schema: string) {
  const url = testUrl('TEST_REDIS_URL', ['redis:', 'rediss:'])
  const redis = new Redis(url.href, {
    keyPrefix: schema + ':',
    lazyConnect: true,
    connectTimeout: 2000,
    commandTimeout: 2000,
    retryStrategy: () => null,
  })
  try {
    // The connection promise reports startup errors through the diagnostic below.
    redis.once('error', () => {})
    await redis.connect()
    await redis.ping()
    return redis
  } catch {
    redis.disconnect()
    throw new Error('Cannot connect to test Redis. Run pnpm services:up and check TEST_REDIS_URL in apps/api/.env.test.')
  }
}
