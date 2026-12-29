import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'
import type { Kysely } from 'kysely'
import type { Database } from '../../../api/src/db/schema.ts'
import { tokenBucket } from '../delivery/controls.ts'
import type { Send } from '../delivery/http.ts'
import { due, processDelivery, type JobRef } from '../processors/delivery.ts'

export function deliveryWorker(db: Kysely<Database>, redisUrl: string, send: Send,
  concurrency = 12, name = 'hookdeck-deliveries') {
  const producer = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false })
  const limiter = new Redis(redisUrl, { maxRetriesPerRequest: 0, enableOfflineQueue: false, commandTimeout: 750 })
  const takeToken = tokenBucket(limiter)
  const consumer = new Redis(redisUrl, { maxRetriesPerRequest: null })
  const queue = new Queue<JobRef>(name, { connection: producer })
  const worker = new Worker<JobRef>(name, async job => {
    await processDelivery(db, job.data, send, takeToken)
  }, { connection: consumer, concurrency, removeOnComplete: { count: 0 }, removeOnFail: { count: 0 } })

  let lastWarning = 0
  function warn() {
    if (Date.now() - lastWarning > 10000) {
      console.error('Delivery queue or database unavailable. Pending deliveries will be checked again.')
      lastWarning = Date.now()
    }
  }
  producer.on('error', warn)
  limiter.on('error', warn)
  consumer.on('error', warn)
  queue.on('error', warn)
  worker.on('error', warn)
  worker.on('failed', warn)
  let stopping = false
  let timer: NodeJS.Timeout
  async function dispatch() {
    try {
      if (producer.status !== 'ready') return
      const pending = await due(db, concurrency)
      if (pending.length && !stopping) {
        await queue.addBulk(pending.map(data => ({
          name: 'deliver', data, opts: { jobId: data.id, removeOnComplete: true, removeOnFail: true },
        })))
      }
    } catch {
      warn()
    } finally {
      if (!stopping) timer = setTimeout(dispatch, 200)
    }
  }
  void dispatch()
  return async () => {
    stopping = true
    clearTimeout(timer)
    await worker.close()
    await queue.close()
    limiter.disconnect()
    producer.disconnect()
    consumer.disconnect()
  }
}
