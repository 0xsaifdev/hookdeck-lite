import 'tsx/esm'
import { randomUUID } from 'node:crypto'
import { Redis } from 'ioredis'
import { expect, test } from 'vitest'
import { buildApp } from '../../src/app.ts'
import { createDatabase } from '../../src/db.ts'
import { createMigrator } from '../../src/db/migrator.ts'

const { TEST_DATABASE_URL, TEST_REDIS_URL } = process.env

test.skipIf(!TEST_DATABASE_URL || !TEST_REDIS_URL)('Argon2id signup, login limits, rotation and logout', async () => {
  const schema = 'auth_' + randomUUID().replaceAll('-', '')
  const admin = createDatabase(TEST_DATABASE_URL!)
  const url = new URL(TEST_DATABASE_URL!)
  url.searchParams.set('options', '-c search_path=' + schema)
  const db = createDatabase(url.href)
  const redis = new Redis(TEST_REDIS_URL!, { keyPrefix: schema + ':' })
  const app = buildApp(async () => {}, false, { db, redis, secure: true })
  const email = schema + '@example.org'
  const payload = { email, password: 'a sufficiently long test password' }
  const headers = { 'x-csrf-protection': '1' }
  const post = (path: string, body = payload) =>
    app.inject({ method: 'POST', url: '/v1/auth/' + path, headers, payload: body })
  const me = (cookie: string) => app.inject({ url: '/v1/auth/me', headers: { cookie } })
  try {
    await admin.schema.createSchema(schema).execute()
    expect((await createMigrator(db, schema).migrateToLatest()).error).toBeUndefined()
    expect((await app.inject({ method: 'POST', url: '/v1/auth/signup', payload })).statusCode).toBe(403)
    expect((await post('signup', { email, password: 'short' })).statusCode).toBe(400)
    const signup = await post('signup')
    expect(signup.statusCode).toBe(201)
    expect(signup.json().user).toEqual({ id: expect.any(String), name: schema, email })
    const row = await db.selectFrom('users').select('password_hash').where('email', '=', email).executeTakeFirstOrThrow()
    expect(row.password_hash).toMatch(/^\$argon2id\$/)
    expect((await post('signup', { ...payload, email: email.toUpperCase() })).statusCode).toBe(409)
    const login = await post('login')
    expect(login.statusCode).toBe(200)
    const raw = String(login.headers['set-cookie'])
    for (const part of ['__Host-session=', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=604800']) {
      expect(raw).toContain(part)
    }
    const cookie = raw.split(';')[0]!
    expect((await me(cookie)).json()).toEqual(signup.json())
    const rotated = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { ...headers, cookie }, payload })
    const next = String(rotated.headers['set-cookie']).split(';')[0]!
    expect((await me(cookie)).statusCode).toBe(401)
    expect((await me(next)).statusCode).toBe(200)
    const logout = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { ...headers, cookie: next } })
    expect(logout.statusCode).toBe(200)
    expect((await me(next)).statusCode).toBe(401)
    for (let i = 0; i < 5; i++) {
      expect((await post('login', { email, password: 'wrong' })).statusCode).toBe(401)
    }
    expect((await post('login')).statusCode).toBe(429)
  } finally {
    await app.close()
    redis.disconnect()
    await db.destroy()
    await admin.schema.dropSchema(schema).ifExists().cascade().execute()
    await admin.destroy()
  }
}, 15000)
