import 'tsx/esm'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import { once } from 'node:events'
import { expect, test, vi } from 'vitest'
import { createMigrator } from '../../src/db/migrator.ts'
import { destinationSecret } from '../../src/modules/destinations/signing.ts'
import { testDatabase } from './services.ts'
import { post, sender, type Send } from '../../../worker/src/delivery/http.ts'
import { processDelivery, due } from '../../../worker/src/processors/delivery.ts'
import { deliveryWorker } from '../../../worker/src/queues/worker.ts'

test('BullMQ retries three failures, records success and recovers interrupted work', async () => {
  const schema = 'worker_' + randomUUID().replaceAll('-', '')
  const { admin, db } = await testDatabase(schema)
  const key = randomBytes(32)
  const received: { body: Buffer, headers: IncomingHttpHeaders }[] = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    received.push({ body: Buffer.concat(chunks), headers: req.headers })
    res.writeHead(received.length <= 3 ? 503 : 204).end()
  })
  let stop: (() => Promise<void>) | undefined
  try {
    await admin.schema.createSchema(schema).execute()
    expect((await createMigrator(db, schema).migrateToLatest()).error).toBeUndefined()
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No receiver port')
    const url = new URL('http://receiver.example.org:' + addr.port + '/hook')
    // Inject a local transport only here. Production always resolves and checks the URL.
    const local: Send = message => post({ url, address: '127.0.0.1' }, message, key, AbortSignal.timeout(2000))
    const user = await db.insertInto('users').values({ name: 'test', email: 'worker@example.org', password_hash: 'test' })
      .returning('id').executeTakeFirstOrThrow()
    const { id: workspace_id } = await db.insertInto('workspaces').values({ name: 'test', created_by: user.id })
      .returning('id').executeTakeFirstOrThrow()
    const source = await db.insertInto('sources').values({ workspace_id, name: 'test', secret_encrypted: key })
      .returning('id').executeTakeFirstOrThrow()
    const dest = await db.insertInto('destinations').values({ workspace_id, name: 'test', url: url.href, paused: true })
      .returningAll().executeTakeFirstOrThrow()
    const body = Buffer.from([255, 0, 1, 2])
    const event = await db.insertInto('events').values({ workspace_id, body, source_id: source.id,
      payload_size_bytes: body.length, content_type: 'application/octet-stream',
      headers: { authorization: 'private', cookie: 'private', 'x-event-type': 'order', 'x-hookdeck-attempt': '999' },
    }).returning('id').executeTakeFirstOrThrow()
    const ref = await db.insertInto('deliveries').values({ workspace_id, event_id: event.id, destination_id: dest.id })
      .returning(['workspace_id', 'id']).executeTakeFirstOrThrow()
    const delivery = () => db.selectFrom('deliveries').selectAll().where('workspace_id', '=', workspace_id)
      .where('id', '=', ref.id).executeTakeFirstOrThrow()
    const eventStatus = async () => (await db.selectFrom('events').select('status').where('workspace_id', '=', workspace_id)
      .where('id', '=', event.id).executeTakeFirstOrThrow()).status

    expect(await due(db, 4)).toEqual([])
    await processDelivery(db, ref, local, async () => true)
    expect(received).toHaveLength(0)
    await db.updateTable('destinations').set({ paused: false }).where('workspace_id', '=', workspace_id).execute()
    const redis = process.env.TEST_REDIS_URL
    if (!redis) throw new Error('Set TEST_REDIS_URL for worker integration tests')
    const queueName = 'test-' + randomUUID()
    stop = deliveryWorker(db, redis, local, 4, queueName)
    for (let n = 1; n <= 3; n++) {
      await vi.waitFor(async () => expect((await delivery()).attempt_count).toBe(n), { timeout: 5000 })
      const row = await delivery()
      expect(row.status).toBe('retrying')
      expect(row.next_attempt_at!.getTime()).toBeGreaterThan(Date.now())
      // Advance persisted due times instead of sleeping through the real schedule.
      await db.updateTable('deliveries').set({ next_attempt_at: new Date(0) })
        .where('workspace_id', '=', workspace_id).where('id', '=', ref.id).execute()
    }
    await vi.waitFor(async () => expect(await eventStatus()).toBe('delivered'), { timeout: 5000 })
    await stop()
    stop = undefined
    const attempts = await db.selectFrom('delivery_attempts').selectAll().where('workspace_id', '=', workspace_id)
      .where('delivery_id', '=', ref.id).orderBy('attempt_no').execute()
    expect(attempts.map(a => a.status_code)).toEqual([503, 503, 503, 204])
    expect((await delivery()).status).toBe('delivered')
    const secret = destinationSecret(key, dest.id, dest.signing_nonce)
    expect(received).toHaveLength(4)
    for (const [index, request] of received.entries()) {
      expect(request.body).toEqual(body)
      expect(request.headers.authorization).toBeUndefined()
      expect(request.headers.cookie).toBeUndefined()
      expect(request.headers['x-event-type']).toBe('order')
      expect(request.headers['x-hookdeck-event-id']).toBe(event.id)
      expect(request.headers['x-hookdeck-attempt']).toBe(String(index + 1))
      const mac = createHmac('sha256', secret)
        .update(request.headers['x-hookdeck-timestamp'] + '.' + event.id + '.' + (index + 1) + '.')
        .update(body).digest('hex')
      expect(request.headers['x-hookdeck-signature']).toBe('sha256=' + mac)
    }
    await processDelivery(db, ref, local, async () => true)
    expect(received).toHaveLength(4)

    const blocked = await db.insertInto('destinations').values({ workspace_id, name: 'private', url: 'http://127.0.0.1/' })
      .returning('id').executeTakeFirstOrThrow()
    const second = await db.insertInto('deliveries').values({
      workspace_id, event_id: event.id, destination_id: blocked.id, max_attempts: 1,
      status: 'delivering', lease_until: new Date(0), lease_id: randomUUID(),
    }).returning(['workspace_id', 'id']).executeTakeFirstOrThrow()
    expect(await due(db, 4)).toEqual([second])
    await Promise.all([processDelivery(db, second, sender(key, true), async () => true), processDelivery(db, second, sender(key, true), async () => true)])
    const failed = await db.selectFrom('deliveries').selectAll().where('workspace_id', '=', workspace_id)
      .where('id', '=', second.id).executeTakeFirstOrThrow()
    expect(failed).toMatchObject({ status: 'dead', attempt_count: 1, next_attempt_at: null })
    expect(failed.dead_at).toBeInstanceOf(Date)
    expect(await eventStatus()).toBe('partially_delivered')
    expect(await due(db, 4)).toEqual([])

    // Shutdown must drain the active HTTP send and commit its result.
    const finalEvent = await db.insertInto('events').values({ workspace_id, body, source_id: source.id,
      payload_size_bytes: body.length }).returning('id').executeTakeFirstOrThrow()
    const finalJob = await db.insertInto('deliveries').values({ workspace_id, event_id: finalEvent.id, destination_id: dest.id })
      .returning('id').executeTakeFirstOrThrow()
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const pending = vi.fn(async () => {
      await wait
      return { status: 200, error: null }
    })
    stop = deliveryWorker(db, redis, pending, 4, queueName)
    await vi.waitFor(() => expect(pending).toHaveBeenCalledOnce(), { timeout: 5000 })
    const draining = stop()
    stop = undefined
    release()
    await draining
    const final = await db.selectFrom('deliveries').select('status').where('workspace_id', '=', workspace_id)
      .where('id', '=', finalJob.id).executeTakeFirstOrThrow()
    expect(final.status).toBe('delivered')
  } finally {
    if (stop) await stop()
    server.close()
    await db.destroy()
    await admin.schema.dropSchema(schema).ifExists().cascade().execute()
    await admin.destroy()
  }
}, 25000)
