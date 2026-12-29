import 'tsx/esm'
import { sql } from 'kysely'
import { processDelivery } from '../../../worker/src/processors/delivery.ts'
import { reconcileHealth, retention } from '../../../worker/src/jobs/maintenance.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { buildApp } from '../../src/app.ts'
import { createMigrator } from '../../src/db/migrator.ts'
import { testDatabase, testRedis } from './services.ts'

test('event history, replay, analytics, retention and streaming export', async () => {
  const schema = 'events_' + randomUUID().replaceAll('-', '')
  const redis = await testRedis(schema)
  const { admin, db } = await testDatabase(schema).catch(error => {
    redis.disconnect()
    throw error
  })
  const encryptionKey = randomBytes(32)
  const sources = { encryptionKey, ingestBaseUrl: 'https://hooks.example.org' }
  const app = buildApp(async () => {}, false, { db, redis, secure: true, sources })
  const csrf = { 'x-csrf-protection': '1' }
  try {
    await admin.schema.createSchema(schema).execute()
    expect((await createMigrator(db, schema).migrateToLatest()).error).toBeUndefined()
    const payload = { email: 'owner@example.org', password: 'long test passphrase' }
    const post = (url: string) => app.inject({ method: 'POST', url, payload, headers: csrf })
    await post('/v1/auth/signup')
    const cookie = String((await post('/v1/auth/login')).headers['set-cookie']).split(';')[0]!
    const workspace = async (name: string) => (await app.inject({
      method: 'POST', url: '/v1/workspaces', headers: { cookie, ...csrf }, payload: { name },
    })).json().workspace.id as string
    const workspace_id = await workspace('A')
    const other = await workspace('B')
    const headers = { cookie, ...csrf, 'x-workspace-id': workspace_id }
    const request = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: object, auth: Record<string, string> = headers) =>
      app.inject({ method, url: '/v1' + path, headers: auth, payload: body })
    const foreign = { ...headers, 'x-workspace-id': other }
    const { id: source_id } = await db.insertInto('sources').values({
      workspace_id, name: 'Test', secret_encrypted: encryptionKey,
    }).returning('id').executeTakeFirstOrThrow()
    const { id: destination_id } = await db.insertInto('destinations').values({
      workspace_id, name: 'Receiver', url: 'https://example.org',
    }).returning('id').executeTakeFirstOrThrow()
    const event = { workspace_id, source_id, body: Buffer.from('abc'), headers: { test: 'x' }, payload_size_bytes: 3 }
    const events = await db.insertInto('events').values([
      { ...event, status: 'dead', sender_event_id: '=formula' }, { ...event, status: 'dead' },
    ]).returning('id').execute()
    const id = events[0]!.id
    const jobs = await db.insertInto('deliveries').values(events.map(({ id }) => ({
      event_id: id, workspace_id, destination_id, status: 'dead' as const,
    }))).returningAll().execute()
    await db.insertInto('delivery_attempts').values({
      delivery_id: jobs[0]!.id, workspace_id, attempt_no: 1, status_code: 500, error: 'HTTP 500', duration_ms: 75,
    }).execute()
    const path = '/events/' + id
    expect((await request('GET', path, undefined, foreign)).statusCode).toBe(404)
    expect((await request('GET', '/events?cursor=bad')).statusCode).toBe(400)
    const first = (await request('GET', '/events?limit=1')).json()
    const next = (await request('GET', '/events?limit=1&cursor=' + first.next_cursor)).json()
    expect(next.events[0].id).not.toBe(first.events[0].id)
    expect(next.next_cursor).toBeNull()
    expect((await request('GET', path)).json().event.body_base64).toBe('YWJj')
    expect((await request('GET', '/events/export')).body).toContain("'=formula")
    const summary = (await request('GET', '/analytics/summary')).json().summary
    expect(summary).toMatchObject({ events_received: 2, failed_attempts: 1, dead_letters: 2 })
    expect(summary.destinations[0].p95_ms).toBe(75)
    await db.updateTable('memberships').set({ role: 'member' }).where('workspace_id', '=', workspace_id).execute()
    expect((await request('GET', '/events?status=failed&destination=' + destination_id)).json().events).toHaveLength(2)
    expect((await request('GET', '/events?to=2020-01-01')).json().events).toHaveLength(0)
    expect((await request('POST', path + '/replay', {}, foreign)).statusCode).toBe(404)
    const filters = { destination: destination_id, source: source_id }
    const bulk = (confirm?: string) => request('POST', '/events/replay', { ...filters, confirm })
    const preview = (await bulk()).json()
    expect(preview).toMatchObject({ delivery_count: 2, queued: 0 })
    expect((await request('POST', path + '/replay', {})).statusCode).toBe(202)
    expect((await request('POST', path + '/replay', {})).statusCode).toBe(409)
    expect((await bulk(preview.confirmation)).statusCode).toBe(409)
    const replay = (await request('GET', path)).json().deliveries[1]
    expect(replay.replay_of_id).toBe(jobs[0]!.id)
    await processDelivery(db, { workspace_id, id: replay.id }, async () => ({ status: 204, error: null }), async () => true)
    const detail = (await request('GET', path)).json()
    expect(detail.event.status).toBe('delivered')
    expect(detail.attempts).toHaveLength(2)
    expect((await request('GET', '/events/dead-letter')).json().events).toHaveLength(1)
    expect((await bulk((await bulk()).json().confirmation)).json().queued).toBe(1)
    await db.updateTable('events').set({ received_at: sql<Date>`now() - interval '31 days'` }).execute()
    expect(await retention(db)).toEqual({ redacted: 2, removed: 0 })
    expect((await request('GET', path)).json().event).toMatchObject({ headers: null, body_base64: null })
    expect((await request('POST', path + '/replay', {})).statusCode).toBe(410)
    await db.updateTable('events').set({ received_at: sql<Date>`now() - interval '91 days'` }).execute()
    expect((await retention(db)).removed).toBe(2)
    expect((await request('GET', path)).statusCode).toBe(404)

    const past = new Date(Date.now() - 60000)
    await db.updateTable('destinations').set({
      paused: true, probe_lease_id: randomUUID(), probe_until: past, circuit_open_until: past,
    }).execute()
    await reconcileHealth(db)
    expect(await db.selectFrom('destinations').selectAll().executeTakeFirst()).toMatchObject({
      paused: true, probe_until: null, probe_lease_id: null, circuit_open_until: past,
    })

    for (let i = 0; i < 10; i++) {
      await sql`insert into events(workspace_id,source_id,payload_size_bytes)
        select ${workspace_id}::uuid,${source_id}::uuid,0 from generate_series(1,5000)`.execute(db)
    }
    const origin = await app.listen({ host: '127.0.0.1', port: 0 })
    const response = await fetch(origin + '/v1/events/export', { headers })
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    let lines = 0
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      for (const byte of chunk.value) if (byte === 10) lines++
    }
    expect(lines).toBe(50001)
  } finally {
    await app.close()
    redis.disconnect()
    await db.destroy()
    await admin.schema.dropSchema(schema).ifExists().cascade().execute()
    await admin.destroy()
  }
}, 60000)
