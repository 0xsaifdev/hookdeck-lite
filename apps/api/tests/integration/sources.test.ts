import 'tsx/esm'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { buildApp } from '../../src/app.ts'
import { createMigrator } from '../../src/db/migrator.ts'
import { verifySourceSignature } from '../../src/modules/sources/secrets.ts'
import { testDatabase, testRedis } from './services.ts'

test('source lifecycle, rotation, permissions and historical events', async () => {
  const schema = 'sources_' + randomUUID().replaceAll('-', '')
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
    const request = (method: 'POST' | 'GET' | 'DELETE' | 'PATCH', path = '', body?: object, auth: Record<string, string> = headers) =>
      app.inject({ method, url: '/v1/sources' + path, headers: auth, payload: body })
    expect((await request('GET', '', undefined, { cookie })).statusCode).toBe(400)
    expect((await request('GET', '', undefined, { 'x-workspace-id': workspace_id })).statusCode).toBe(401)
    expect((await request('POST', '', { name: 'a' }, { cookie, 'x-workspace-id': workspace_id })).statusCode).toBe(403)
    expect((await request('POST', '', { name: ' ' })).statusCode).toBe(400)
    expect((await request('POST', '', { name: 'a', workspace_id: other })).statusCode).toBe(400)
    const created = await request('POST', '', { name: ' Stripe ' })
    expect(created.statusCode).toBe(201)
    const { source, signing_secret } = created.json()
    const path = '/' + source.id
    expect(source).toMatchObject({ workspace_id, enabled: true, name: 'Stripe', ingest_url: 'https://hooks.example.org/i' + path })
    expect(created.headers['cache-control']).toBe('no-store')
    const load = () => db.selectFrom('sources').selectAll().where('workspace_id', '=', workspace_id)
      .where('id', '=', source.id).executeTakeFirstOrThrow()
    const initial = await load()
    expect(initial.secret_encrypted.includes(signing_secret)).toBe(false)
    const body = Buffer.from('raw')
    const sign = (secret: string) => createHmac('sha256', secret).update(body).digest()
    expect(verifySourceSignature(encryptionKey, initial, body, sign(signing_secret))).toBe(true)
    const list = await request('GET')
    expect(list.json()).toEqual({ sources: [source] })
    expect(list.body).not.toMatch(/signing_secret|secret_encrypted/)
    const foreign = { ...headers, 'x-workspace-id': other }
    expect((await request('GET', '', undefined, foreign)).json().sources).toEqual([])
    expect((await request('GET', path, undefined, foreign)).statusCode).toBe(404)
    expect((await request('DELETE', path, undefined, foreign)).statusCode).toBe(404)
    expect((await request('PATCH', path, { enabled: false, name: 'Renamed' })).json().source)
      .toMatchObject({ enabled: false, name: 'Renamed' })
    expect((await request('PATCH', path, { enabled: true })).statusCode).toBe(200)
    const rotate = () => request('POST', path + '/rotate-secret')
    const attempts = await Promise.all([rotate(), rotate()])
    expect(attempts.map(r => r.statusCode).sort()).toEqual([200, 409])
    const next = attempts.find(r => r.statusCode === 200)!.json().signing_secret
    const rotated = await load()
    expect(next).not.toBe(signing_secret)
    expect(rotated.previous_secret_expires_at!.getTime() - rotated.secret_rotated_at!.getTime()).toBe(86400000)
    expect(verifySourceSignature(encryptionKey, rotated, body, sign(next))).toBe(true)
    expect(verifySourceSignature(encryptionKey, rotated, body, sign(signing_secret))).toBe(true)
    expect((await request('GET', path)).body).not.toMatch(/signing_secret|secret_encrypted/)
    await db.updateTable('sources').set({ previous_secret_expires_at: new Date(0) })
      .where('workspace_id', '=', workspace_id).where('id', '=', source.id).execute()
    expect((await rotate()).statusCode).toBe(200)

    const token = randomBytes(32).toString('hex')
    const bearer = { ...csrf, authorization: 'Bearer ' + token, 'x-workspace-id': workspace_id }
    await db.insertInto('api_keys').values({ workspace_id, created_by: owner.id, name: 'test',
      key_prefix: token.slice(0, 6), key_hash: createHash('sha256').update(token).digest('hex') }).execute()
    expect((await request('GET', '', undefined, bearer)).statusCode).toBe(200)
    expect((await request('POST', '', { name: 'programmatic' }, bearer)).statusCode).toBe(201)
    expect((await request('POST', path + '/rotate-secret', undefined, bearer)).statusCode).toBe(401)
    expect((await request('GET', '', undefined, { ...bearer, 'x-workspace-id': other })).statusCode).toBe(401)
    await db.updateTable('api_keys').set({ revoked_at: new Date() }).where('workspace_id', '=', workspace_id).execute()
    expect((await request('GET', '', undefined, bearer)).statusCode).toBe(401)

    await db.insertInto('events').values({ workspace_id, source_id: source.id, body, payload_size_bytes: body.length }).execute()
    expect((await request('DELETE', path)).statusCode).toBe(200)
    expect((await request('GET', path)).statusCode).toBe(404)
    expect((await rotate()).statusCode).toBe(404)
    expect((await request('PATCH', path, { enabled: true })).statusCode).toBe(404)
    expect((await load()).enabled).toBe(false)
    expect(await db.selectFrom('events').select('id').where('workspace_id', '=', workspace_id)
      .where('source_id', '=', source.id).execute()).toHaveLength(1)
    await db.updateTable('memberships').set({ role: 'member' }).where('workspace_id', '=', workspace_id).execute()
    expect((await request('GET')).statusCode).toBe(200)
    expect((await request('POST', '', { name: 'denied' })).statusCode).toBe(403)
    await db.deleteFrom('memberships').where('workspace_id', '=', workspace_id).execute()
    expect((await request('GET')).statusCode).toBe(404)
  } finally {
    await app.close()
    redis.disconnect()
    await db.destroy()
    await admin.schema.dropSchema(schema).ifExists().cascade().execute()
    await admin.destroy()
  }
}, 15000)
