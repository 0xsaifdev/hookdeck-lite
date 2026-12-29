import 'tsx/esm'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { buildApp } from '../../src/app.ts'
import { createMigrator } from '../../src/db/migrator.ts'
import { testDatabase, testRedis } from './services.ts'

test('destination management, routing, health and isolation', async () => {
  const schema = 'destinations_' + randomUUID().replaceAll('-', '')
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
    const owner = (await post('/v1/auth/signup')).json().user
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
    const base = '/destinations'
    const input = { name: 'Receiver', url: 'https://8.8.8.8/receive' }
    expect((await request('POST', base, input, { cookie, 'x-workspace-id': workspace_id })).statusCode).toBe(403)
    for (const changes of [{ url: 'https://127.0.0.1' }, { url: 'http://8.8.8.8' }, { timeout_ms: 0 },
      { max_attempts: -1 }, { rate_limit_per_second: 0 }, { rate_limit_per_second: 10001 }, { name: ' ' }, { workspace_id: other }]) {
      expect((await request('POST', base, { ...input, ...changes })).statusCode).toBe(400)
    }
    const created = await request('POST', base, input)
    expect(created.statusCode).toBe(201)
    const dest = created.json().destination
    expect(created.json().signing_secret).toMatch(/^whout_/)
    expect(dest).not.toHaveProperty('signing_nonce')
    expect(dest).toMatchObject({ ...input, workspace_id, timeout_ms: 10000, max_attempts: 8, paused: false, rate_limit_per_second: 50 })
    const path = base + '/' + dest.id
    expect((await request('GET', path)).json()).toEqual({ destination: dest })
    const rotated = await request('POST', path + '/rotate-secret')
    expect(rotated.json().signing_secret).toMatch(/^whout_/)
    expect(rotated.json().signing_secret).not.toBe(created.json().signing_secret)
    expect((await request('GET', base, undefined, foreign)).json().destinations).toEqual([])
    expect((await request('GET', path, undefined, foreign)).statusCode).toBe(404)
    expect((await request('DELETE', path, undefined, foreign)).statusCode).toBe(404)
    expect((await request('PATCH', path, { url: 'https://[::1]' })).statusCode).toBe(400)
    expect((await request('PATCH', path, { paused: true, timeout_ms: 3000, rate_limit_per_second: 12, max_attempts: 3 })).json().destination)
      .toMatchObject({ paused: true, timeout_ms: 3000, rate_limit_per_second: 12, max_attempts: 3, url: input.url })
    const source_id = (await request('POST', '/sources', { name: 'A' })).json().source.id
    const links = '/sources/' + source_id + '/destinations'
    const link = { destination_id: dest.id }
    const outside = (await request('POST', base, input, foreign)).json().destination
    expect((await request('POST', links, { destination_id: outside.id })).statusCode).toBe(404)
    expect((await request('POST', links, link, foreign)).statusCode).toBe(404)
    expect((await request('POST', links, link)).statusCode).toBe(201)
    expect((await request('POST', links, link)).statusCode).toBe(409)
    expect((await request('GET', links)).json().destinations[0].paused).toBe(true)
    expect((await request('DELETE', links + '/' + dest.id)).statusCode).toBe(200)
    expect((await request('POST', links, link)).statusCode).toBe(201)
    const health = path + '/health'
    expect((await request('GET', health)).json().health).toMatchObject({ attempts: 0, success_rate: null, circuit_state: 'closed', rate_limit_per_second: 12 })
    const event = await db.insertInto('events').values({ workspace_id, source_id, payload_size_bytes: 0 })
      .returning('id').executeTakeFirstOrThrow()
    const delivery = await db.insertInto('deliveries').values({ workspace_id, ...link, event_id: event.id })
      .returning('id').executeTakeFirstOrThrow()
    const attempt = { workspace_id, delivery_id: delivery.id, duration_ms: 100 }
    await db.insertInto('delivery_attempts').values([
      { ...attempt, attempt_no: 1, status_code: 500, attempted_at: new Date(0) },
      { ...attempt, attempt_no: 2, status_code: null, error: 'timeout' },
      { ...attempt, attempt_no: 3, status_code: 204 },
    ]).execute()
    expect((await request('GET', health)).json().health).toMatchObject({
      attempts: 2, successful: 1, success_rate: 0.5, last_error: { error: 'timeout' },
    })
    const token = randomBytes(32).toString('hex')
    const bearer = { ...csrf, authorization: 'Bearer ' + token, 'x-workspace-id': workspace_id }
    await db.insertInto('api_keys').values({ workspace_id, created_by: owner.id, name: 'test',
      key_prefix: token.slice(0, 6), key_hash: createHash('sha256').update(token).digest('hex') }).execute()
    expect((await request('GET', base, undefined, bearer)).statusCode).toBe(200)
    expect((await request('PATCH', path, { paused: false }, bearer)).json().destination.paused).toBe(false)
    expect((await request('DELETE', path, undefined, bearer)).statusCode).toBe(401)
    const second = (await request('POST', base, input, bearer)).json().destination
    expect((await request('POST', links, { destination_id: second.id })).statusCode).toBe(201)
    expect((await request('GET', links)).json().destinations).toHaveLength(2)
    expect((await request('DELETE', path)).statusCode).toBe(200)
    expect((await request('GET', path)).statusCode).toBe(404)
    expect((await request('POST', links, link)).statusCode).toBe(404)
    expect((await request('GET', links)).json().destinations).toEqual([second])
    expect(await db.selectFrom('delivery_attempts').select('id').where('workspace_id', '=', workspace_id)
      .where('delivery_id', '=', delivery.id).execute()).toHaveLength(3)
    expect((await request('DELETE', '/sources/' + source_id)).statusCode).toBe(200)
    expect(await db.selectFrom('source_destinations').selectAll().where('workspace_id', '=', workspace_id).execute()).toEqual([])
    await db.updateTable('memberships').set({ role: 'member' }).where('workspace_id', '=', workspace_id).execute()
    expect((await request('GET', base)).statusCode).toBe(200)
    expect((await request('POST', base, input)).statusCode).toBe(403)
    expect((await request('PATCH', base + '/' + second.id, { paused: true })).statusCode).toBe(403)
  } finally {
    await app.close()
    redis.disconnect()
    await db.destroy()
    await admin.schema.dropSchema(schema).ifExists().cascade().execute()
    await admin.destroy()
  }
}, 15000)
