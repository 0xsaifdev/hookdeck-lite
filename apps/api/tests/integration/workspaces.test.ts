import 'tsx/esm'
import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { buildApp } from '../../src/app.ts'
import { testDatabase, testRedis } from './services.ts'
import { createMigrator } from '../../src/db/migrator.ts'

test('workspace ownership, invitations and cross-tenant isolation', async () => {
  const schema = 'workspace_' + randomUUID().replaceAll('-', '')
  const redis = await testRedis(schema)
  const { admin, db } = await testDatabase(schema).catch(error => {
    redis.disconnect()
    throw error
  })
  const app = buildApp(async () => {}, false, { db, redis, secure: true })
  const csrf = { 'x-csrf-protection': '1' }
  async function account(name: string) {
    const payload = { name, email: name + '@example.org', password: 'a sufficiently long test password' }
    const headers = csrf
    const signup = await app.inject({ method: 'POST', url: '/v1/auth/signup', headers, payload })
    expect(signup.statusCode).toBe(201)
    const login = await app.inject({ method: 'POST', url: '/v1/auth/login', headers, payload })
    expect(login.statusCode).toBe(200)
    const cookie = String(login.headers['set-cookie']).split(';')[0]!
    return {
      id: signup.json().user.id as string,
      request: (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path = '', body?: object, protect = true) =>
        app.inject({ method, url: '/v1/workspaces' + path, headers: { cookie, ...(protect ? csrf : {}) }, payload: body }),
    }
  }
  try {
    await admin.schema.createSchema(schema).execute()
    expect((await createMigrator(db, schema).migrateToLatest()).error).toBeUndefined()
    expect((await app.inject('/v1/workspaces')).statusCode).toBe(401)
    const owner = await account('owner')
    const member = await account('member')
    const outsider = await account('outsider')
    expect((await owner.request('POST', '', { name: '  ' })).statusCode).toBe(400)
    expect((await owner.request('POST', '', { name: 'A', created_by: member.id })).statusCode).toBe(400)
    const created = await owner.request('POST', '', { name: ' A ' })
    expect(created.statusCode).toBe(201)
    const workspace = created.json().workspace
    expect(workspace).toMatchObject({ name: 'A', role: 'owner', created_by: owner.id, retention_days: 30, metadata_retention_days: 90 })
    const path = '/' + workspace.id
    const other = (await outsider.request('POST', '', { name: 'B' })).json().workspace
    expect((await owner.request('GET')).json().workspaces).toEqual([workspace])
    expect((await owner.request('GET', '/' + other.id)).statusCode).toBe(404)
    expect((await outsider.request('GET', path)).statusCode).toBe(404)
    expect((await outsider.request('PATCH', path, { name: 'B' })).statusCode).toBe(404)
    expect((await owner.request('PATCH', path, { name: 'B' }, false)).statusCode).toBe(403)
    expect((await owner.request('PATCH', path, { retention_days: 91 })).statusCode).toBe(400)
    expect((await owner.request('PATCH', path, { name: 'Team', retention_days: 7 })).json().workspace)
      .toMatchObject({ name: 'Team', retention_days: 7 })
    const invites = path + '/invitations'
    const invite = () => owner.request('POST', invites, { user_id: member.id })
    const first = (await invite()).json().invitation
    expect((await invite()).statusCode).toBe(409)
    expect((await owner.request('GET', invites)).json().invitations).toEqual([first])
    expect((await member.request('GET', path + '/members')).statusCode).toBe(404)
    expect((await owner.request('DELETE', invites + '/' + first.id)).statusCode).toBe(200)
    expect((await member.request('POST', '/invitations/' + first.id + '/accept')).statusCode).toBe(404)
    const pending = (await invite()).json().invitation
    const accept = '/invitations/' + pending.id + '/accept'
    expect((await member.request('GET', '/invitations')).json().invitations).toMatchObject([{ id: pending.id }])
    expect((await outsider.request('POST', accept)).statusCode).toBe(404)
    const attempts = await Promise.all([member.request('POST', accept), member.request('POST', accept)])
    expect(attempts.map(r => r.statusCode).sort()).toEqual([200, 404])
    expect(attempts.find(r => r.statusCode === 200)?.json().workspace.role).toBe('member')
    expect((await invite()).statusCode).toBe(409)
    expect((await member.request('GET', path + '/members')).json().members).toHaveLength(2)
    expect((await member.request('PATCH', path, { name: 'X' })).statusCode).toBe(403)
    expect((await member.request('POST', invites, { user_id: outsider.id })).statusCode).toBe(403)
    const keys = path + '/keys'
    expect((await member.request('GET', keys)).statusCode).toBe(403)
    expect((await member.request('POST', keys, { name: 'Example' })).statusCode).toBe(403)
    const { key, token } = (await owner.request('POST', keys, { name: 'Automation' })).json()
    const listed = (await owner.request('GET', keys)).json()
    expect(listed).toEqual({ keys: [key] })
    expect(key).not.toHaveProperty('key_hash')
    const access = () => app.inject({ method: 'GET', url: '/v1/events',
      headers: { authorization: 'Bearer ' + token, 'x-workspace-id': workspace.id } })
    expect((await access()).statusCode).toBe(200)
    expect((await outsider.request('DELETE', '/' + other.id + '/keys/' + key.id)).statusCode).toBe(404)
    expect((await member.request('DELETE', keys + '/' + key.id)).statusCode).toBe(403)
    expect((await owner.request('DELETE', keys + '/' + key.id)).statusCode).toBe(200)
    expect((await access()).statusCode).toBe(401)
    const members = path + '/members/'
    expect((await member.request('DELETE', members + owner.id)).statusCode).toBe(403)
    expect((await owner.request('DELETE', members + owner.id)).statusCode).toBe(404)
    expect((await owner.request('DELETE', members + member.id, undefined, false)).statusCode).toBe(403)
    expect((await owner.request('DELETE', members + member.id)).statusCode).toBe(200)
    expect((await member.request('GET', path)).statusCode).toBe(404)
    expect((await member.request('GET')).json().workspaces).toEqual([])
  } finally {
    await app.close()
    redis.disconnect()
    await db.destroy()
    await admin.schema.dropSchema(schema).ifExists().cascade().execute()
    await admin.destroy()
  }
}, 15000)
