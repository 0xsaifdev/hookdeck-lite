import { scheduleMaintenance } from './jobs/maintenance.ts'
import { z } from 'zod'
import { createDatabase } from '../../api/src/db.ts'
import { sender } from './delivery/http.ts'
import { deliveryWorker } from './queues/worker.ts'

const config = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  SOURCE_ENCRYPTION_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/),
  WORKER_CONCURRENCY: z.coerce.number().int().min(2).max(100).default(12),
}).parse(process.env)

const db = createDatabase(config.DATABASE_URL)
const send = sender(Buffer.from(config.SOURCE_ENCRYPTION_KEY, 'hex'), process.env.NODE_ENV === 'development')
const stop = deliveryWorker(db, config.REDIS_URL, send, config.WORKER_CONCURRENCY)
const stopMaintenance = scheduleMaintenance(db)
console.log('Delivery worker started')

let closing = false
async function shutdown() {
  if (closing) return
  closing = true
  const deadline = setTimeout(() => process.exit(1), 30000)
  deadline.unref()
  try {
    await Promise.all([stop(), stopMaintenance()])
    await db.destroy()
  } catch {
    console.error('Unable to drain delivery worker')
    process.exitCode = 1
  }
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
