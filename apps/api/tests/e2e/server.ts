import { randomBytes, randomUUID } from 'node:crypto'
import { buildApp } from '../../src/app.ts'
import { createMigrator } from '../../src/db/migrator.ts'
import { testDatabase, testRedis } from '../integration/services.ts'
import { deliveryWorker } from '../../../worker/src/queues/worker.ts'

const schema = 'dashboard_' + randomUUID().replaceAll('-', '')
const { admin, db } = await testDatabase(schema)
const redis = await testRedis(schema)
const origin = 'http://127.0.0.1:3217'
const app = buildApp(async () => {}, false, {
  db,
  redis,
  secure: false,
  sources: { encryptionKey: randomBytes(32), ingestBaseUrl: origin },
})
let stop: (() => Promise<void>) | undefined
async function close() {
  await app.close()
  await stop?.()
  redis.disconnect()
  await db.destroy()
  await admin.schema.dropSchema(schema).ifExists().cascade().execute()
  await admin.destroy()
}
try {
  await admin.schema.createSchema(schema).execute()
  const { error } = await createMigrator(db, schema).migrateToLatest()
  if (error) throw error
  // No external traffic. Preserve real queueing, attempt recording and replay.
  stop = deliveryWorker(
    db,
    process.env.TEST_REDIS_URL!,
    async (message) =>
      new URL(message.url).pathname === '/fixed'
        ? { status: 204, error: null }
        : { status: 500, error: 'Receiver failed' },
    2,
    schema,
  )
  await app.listen({ host: '127.0.0.1', port: 3217 })
  process.once('SIGTERM', close)
  process.once('SIGINT', close)
} catch (error) {
  await close()
  throw error
}
