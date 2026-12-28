import 'tsx/esm'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { Redis } from 'ioredis'
import { sql } from 'kysely'
import { expect, test } from 'vitest'
import { buildApp } from '../../src/app.ts'
import { createMigrator } from '../../src/db/migrator.ts'
import { sourceService } from '../../src/modules/sources/service.ts'
import { testDatabase } from './services.ts'

test('ingest commits signed bytes and all delivery jobs without Redis', async () => {
  const schema = 'ingest_' + randomUUID().replaceAll('-', '')
  const { admin, db } = await testDatabase(schema)
  const redis = new Redis({ lazyConnect: true, enableOfflineQueue: false })
  redis.disconnect()
  const encryptionKey = randomBytes(32)
  const app = buildApp(async () => { throw new Error('Redis offline') }, false, {
    db, redis, secure: true, sources: { encryptionKey, ingestBaseUrl: 'https://hooks.example.org' },
  })
  try {
    await admin.schema.createSchema(schema).execute()
    expect((await createMigrator(db, schema).migrateToLatest()).error).toBeUndefined()
    expect((await app.inject('/readyz')).statusCode).toBe(503)
    const user = await db.insertInto('users').values({ name: 'owner', email: 'owner@example.org', password_hash: 'test' })
      .returning('id').executeTakeFirstOrThrow()
    const { id: workspace_id } = await db.insertInto('workspaces').values({ name: 'team', created_by: user.id })
      .returning('id').executeTakeFirstOrThrow()
    const sources = sourceService(db, workspace_id, encryptionKey)
    const { source, signing_secret } = await sources.create({ name: 'orders' })
    const url = '/i/' + source.id
    const raw = Buffer.from('{ "n": 1.00 }\n')
    const sign = (body: Buffer, secret = signing_secret) => createHmac('sha256', secret).update(body).digest('hex')
    const send = (payload: Buffer, headers: Record<string, string>, path = url) =>
      app.inject({ method: 'POST', url: path, headers, payload })
    const events = () => db.selectFrom('events').where('workspace_id', '=', workspace_id).selectAll().execute()
    const jobs = () => db.selectFrom('deliveries').where('workspace_id', '=', workspace_id).selectAll().execute()
    const signature = 'x-hookdeck-signature'
    const time = 'x-hookdeck-timestamp'
    const sender = 'x-hookdeck-event-id'
    const now = Math.floor(Date.now() / 1000)
    const basic = { [signature]: 'sha256=' + sign(raw), 'content-type': 'application/json' }
    expect((await send(raw, {})).statusCode).toBe(401)
    expect((await send(raw, { [signature]: 'broken' })).statusCode).toBe(401)
    expect((await send(Buffer.from('{"n":1}'), basic)).statusCode).toBe(401)
    expect((await send(raw, { ...basic, [sender]: 'injected' })).statusCode).toBe(401)
    expect((await send(raw, { ...basic, [sender]: '' })).statusCode).toBe(400)
    for (const stamp of ['abc', String(now - 301), String(now + 600)]) {
      expect((await send(raw, { ...basic, [time]: stamp })).json().error.code).toBe('INVALID_TIMESTAMP')
    }
    expect((await send(Buffer.alloc(1048577), basic)).statusCode).toBe(413)
    expect((await send(raw, basic, '/i/' + randomUUID())).statusCode).toBe(404)
    await sources.edit(source.id, { enabled: false })
    expect((await send(raw, basic)).statusCode).toBe(403)
    await sources.edit(source.id, { enabled: true })
    expect(await events()).toHaveLength(0)

    const targets = await db.insertInto('destinations').values([false, true].map(paused => ({
      workspace_id, name: 'receiver', url: 'https://example.org', paused, max_attempts: paused ? 3 : 7,
    }))).returning('id').execute()
    await db.insertInto('source_destinations').values(targets.map(d => ({
      workspace_id, source_id: source.id, destination_id: d.id,
    }))).execute()

    // Force a failure after inserting the event and verify both writes roll back.
    await sql`alter table deliveries add constraint simulate_failure check (false)`.execute(db)
    expect((await send(raw, basic)).statusCode).toBe(503)
    expect(await events()).toHaveLength(0)
    expect(await jobs()).toHaveLength(0)
    await sql`alter table deliveries drop constraint simulate_failure`.execute(db)

    const signed = Buffer.concat([Buffer.from(now + '\nevt-1\n'), raw])
    const headers = {
      ...basic, [signature]: sign(signed, 'v1:' + signing_secret), [time]: String(now), [sender]: 'evt-1',
      'x-workspace-id': randomUUID(), 'x-custom': 'keep', authorization: 'private', cookie: 'test=private',
    }
    expect((await send(raw, { ...headers, [time]: String(now + 1) })).statusCode).toBe(401)
    expect((await send(signed, { [signature]: headers[signature] })).statusCode).toBe(401)
    const responses = await Promise.all([send(raw, headers), send(raw, headers, '/ingest/' + source.id)])
    expect(responses.map(r => r.statusCode)).toEqual([202, 202])
    expect(responses.map(r => r.json().duplicate).sort()).toEqual([false, true])
    const event_id = responses[0]!.json().event_id
    expect(responses[1]!.json().event_id).toBe(event_id)
    const rows = await events()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: event_id, workspace_id, source_id: source.id, body: raw, status: 'queued',
      sender_event_id: 'evt-1', payload_size_bytes: raw.length, content_type: 'application/json',
      headers: { 'x-custom': 'keep' },
    })
    for (const name of ['authorization', 'cookie', signature, 'x-workspace-id']) {
      expect(rows[0]!.headers).not.toHaveProperty(name)
    }
    const deliveries = await jobs()
    expect(deliveries.map(d => d.max_attempts).sort()).toEqual([3, 7])
    expect(deliveries.every(d => d.event_id === event_id && d.status === 'queued')).toBe(true)

    const other = await sources.create({ name: 'another source' })
    const otherResponse = await send(raw, { ...headers, [signature]: sign(signed, 'v1:' + other.signing_secret) }, '/i/' + other.source.id)
    expect(otherResponse.statusCode).toBe(202)
    expect(otherResponse.json().event_id).not.toBe(event_id)
    expect((await events()).find(e => e.source_id === other.source.id)?.status).toBe('received')
    expect(await jobs()).toHaveLength(2)

    const binary = Buffer.alloc(1048576, 255)
    const accepted = await send(binary, { [signature]: sign(binary), 'content-type': 'application/octet-stream' })
    expect(accepted.statusCode).toBe(202)
    const stored = await db.selectFrom('events').select('body').where('workspace_id', '=', workspace_id)
      .where('id', '=', accepted.json().event_id).executeTakeFirstOrThrow()
    expect(stored.body?.equals(binary)).toBe(true)
    const rotated = await sources.rotate(source.id)
    if (!rotated || rotated === 'pending') throw new Error('Expected rotation')
    expect((await send(raw, basic)).statusCode).toBe(202)
    await db.updateTable('sources').set({ previous_secret_expires_at: new Date(0) })
      .where('workspace_id', '=', workspace_id).where('id', '=', source.id).execute()
    expect((await send(raw, basic)).statusCode).toBe(401)
    expect((await send(raw, { [signature]: sign(raw, rotated.signing_secret) })).statusCode).toBe(202)
    await sources.remove(source.id)
    expect((await send(raw, basic)).statusCode).toBe(404)
  } finally {
    await app.close()
    await db.destroy()
    await admin.schema.dropSchema(schema).ifExists().cascade().execute()
    await admin.destroy()
  }
}, 15000)
