import 'tsx/esm'
import { randomUUID } from 'node:crypto'
import { expect, test, vi } from 'vitest'
import { createMigrator } from '../../src/db/migrator.ts'
import { destinationService } from '../../src/modules/destinations/service.ts'
import { tokenBucket } from '../../../worker/src/delivery/controls.ts'
import { due, processDelivery, type JobRef } from '../../../worker/src/processors/delivery.ts'
import { testDatabase, testRedis } from './services.ts'

function barrier() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

test('workers share one atomic token bucket per destination and refill after a burst', async () => {
  const namespace = 'bucket_' + randomUUID()
  const redis = await testRedis(namespace)
  const peer = await testRedis(namespace)
  try {
    const a = tokenBucket(redis)
    const b = tokenBucket(peer)
    const burst = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b)('team', 'slow', 1)))
    expect(burst.filter(Boolean)).toHaveLength(1)
    expect(await b('team', 'other', 1)).toBe(true)
    expect(await b('other', 'slow', 1)).toBe(true)
    await vi.waitFor(async () => expect(await a('team', 'slow', 1)).toBe(true), { timeout: 2000 })
    expect(await b('team', 'slow', 1)).toBe(false)
  } finally {
    redis.disconnect()
    peer.disconnect()
  }
})

test('worker isolates failures and admits one fenced recovery probe, preserving retry budgets', async () => {
  const schema = 'control_' + randomUUID().replaceAll('-', '')
  const { admin, db } = await testDatabase(schema)
  const redis = await testRedis(schema)
  const take = tokenBucket(redis)
  try {
    await admin.schema.createSchema(schema).execute()
    expect((await createMigrator(db, schema).migrateToLatest()).error).toBeUndefined()
    const user = await db.insertInto('users').values({ name: 'test', email: 'test@example.org', password_hash: 'test' })
      .returning('id').executeTakeFirstOrThrow()
    const { id: workspace_id } = await db.insertInto('workspaces').values({ name: 'team', created_by: user.id })
      .returning('id').executeTakeFirstOrThrow()
    const source = await db.insertInto('sources').values({ workspace_id, name: 'in', secret_encrypted: Buffer.alloc(32) })
      .returning('id').executeTakeFirstOrThrow()
    const destinations = destinationService(db, workspace_id)
    const { id } = await destinations.create({ name: 'failing', url: 'https://example.org' })
    const other = await destinations.create({ name: 'other', url: 'https://example.org', rate_limit_per_second: 1 })
    async function enqueue(destination_id = id) {
      const event = await db.insertInto('events').values({ workspace_id, source_id: source.id,
        status: 'queued', body: Buffer.alloc(0), payload_size_bytes: 0 }).returning('id').executeTakeFirstOrThrow()
      return db.insertInto('deliveries').values({ workspace_id, event_id: event.id, destination_id })
        .returning(['workspace_id', 'id']).executeTakeFirstOrThrow()
    }
    const status = (ref: JobRef) => db.selectFrom('deliveries').select(['status', 'attempt_count'])
      .where('workspace_id', '=', workspace_id).where('id', '=', ref.id).executeTakeFirstOrThrow()
    const expire = () => db.updateTable('destinations').set({ circuit_open_until: new Date(0) })
      .where('workspace_id', '=', workspace_id).where('id', '=', id).execute()
    const failure = async () => ({ status: 503, error: 'HTTP 503' })
    const success = async () => ({ status: 204, error: null })
    await processDelivery(db, await enqueue(), failure, take)
    await processDelivery(db, await enqueue(), success, take)
    expect((await destinations.health(id))?.consecutive_failures).toBe(0)
    for (let i = 0; i < 19; i++) await processDelivery(db, await enqueue(), failure, take)
    expect(await destinations.health(id)).toMatchObject({ circuit_state: 'closed', consecutive_failures: 19 })

    // A successful HTTP request from before opening must not close the circuit.
    const gate = barrier()
    const started = barrier()
    const stale = processDelivery(db, await enqueue(), async () => {
      started.resolve()
      await gate.promise
      return success()
    }, take)
    await started.promise
    await processDelivery(db, await enqueue(), failure, take)
    gate.resolve()
    await stale
    const health = await destinations.health(id)
    expect(health).toMatchObject({ circuit_state: 'open', consecutive_failures: 20, paused: false })
    expect(health!.circuit_open_until!.getTime() - Date.now()).toBeGreaterThan(290000)

    const pending = await enqueue()
    const another = await enqueue()
    const allowed = await enqueue(other.id)
    expect(await due(db, 8)).toEqual([allowed])
    const send = vi.fn(success)
    await processDelivery(db, pending, send, take)
    expect(send).not.toHaveBeenCalled()
    await processDelivery(db, allowed, send, take)
    const limited = await enqueue(other.id)
    await processDelivery(db, limited, send, take)
    expect(send).toHaveBeenCalledTimes(1)
    expect(await status(limited)).toEqual({ status: 'queued', attempt_count: 0 })

    await expire()
    await destinations.edit(id, { paused: true })
    await processDelivery(db, pending, send, take)
    expect(await status(pending)).toEqual({ status: 'queued', attempt_count: 0 })
    await destinations.edit(id, { paused: false })
    const hold = barrier()
    const probing = barrier()
    const first = processDelivery(db, pending, async () => {
      probing.resolve()
      await hold.promise
      return failure()
    }, take)
    await probing.promise
    expect(await destinations.health(id)).toMatchObject({ circuit_state: 'half_open', probe_in_flight: true })
    await processDelivery(db, another, send, take)
    expect(await status(another)).toEqual({ status: 'queued', attempt_count: 0 })
    expect(await due(db, 8)).not.toContainEqual(another)
    hold.resolve()
    await first
    expect(await destinations.health(id)).toMatchObject({ circuit_state: 'open', probe_in_flight: false })
    await expire()
    await processDelivery(db, another, send, take)
    expect(await destinations.health(id)).toMatchObject({ circuit_state: 'closed', consecutive_failures: 0, circuit_open_until: null })

    // Simulate a crash during a probe. Its late failure must not undo the replacement's success.
    await db.updateTable('destinations').set({ consecutive_failures: 20, circuit_open_until: new Date(0) })
      .where('workspace_id', '=', workspace_id).where('id', '=', id).execute()
    const abandoned = await enqueue()
    const replacement = await enqueue()
    const release = barrier()
    const inFlight = barrier()
    const late = processDelivery(db, abandoned, async () => {
      inFlight.resolve()
      await release.promise
      return failure()
    }, take)
    await inFlight.promise
    await db.updateTable('deliveries').set({ lease_until: new Date(0) })
      .where('workspace_id', '=', workspace_id).where('id', '=', abandoned.id).execute()
    await db.updateTable('destinations').set({ probe_until: new Date(0) })
      .where('workspace_id', '=', workspace_id).where('id', '=', id).execute()
    await processDelivery(db, replacement, success, take)
    release.resolve()
    await late
    expect(await destinations.get(id)).toMatchObject({ circuit_state: 'closed', consecutive_failures: 0 })

    redis.disconnect()
    const offline = await enqueue()
    await expect(processDelivery(db, offline, send, take)).rejects.toThrow()
    expect(await status(offline)).toEqual({ status: 'queued', attempt_count: 0 })
  } finally {
    redis.disconnect()
    await db.destroy()
    await admin.schema.dropSchema(schema).ifExists().cascade().execute()
    await admin.destroy()
  }
}, 20000)
