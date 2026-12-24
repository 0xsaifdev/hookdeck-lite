import { createHash, randomBytes } from 'node:crypto'
import { hash, verify } from '@node-rs/argon2'
import type { Redis } from 'ioredis'
import { sql, type Kysely } from 'kysely'
import type { Database } from '../../db/schema.ts'

// @node-rs/argon2 declares Algorithm.Argon2id as an ambient const enum.
const ARGON2ID = 2
const params = { algorithm: ARGON2ID, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const
export const sessionSeconds = 7 * 24 * 60 * 60
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const sessionKey = (token: string) => 'auth:session:' + digest(token)
const loginKey = (email: string) => 'auth:login:' + digest(email)

// Reserve before verification so simultaneous attempts share the same limit.
const reserve = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('EXPIRE', KEYS[1], 900) end
  if count > tonumber(ARGV[1]) then return redis.call('TTL', KEYS[1]) end
  return -1
`

export async function createAuthService(db: Kysely<Database>, redis: Redis) {
  const dummyHash = await hash(randomBytes(32), params)
  return {
    async limit(ip: string, email?: string) {
      const keys: [string, number][] = [['auth:ip:' + digest(ip), 60]]
      if (email) keys.push([loginKey(email), 5])
      for (const [key, max] of keys) {
        const ttl = Number(await redis.eval(reserve, 1, key, max))
        if (ttl >= 0) return Math.max(1, ttl)
      }
      return 0
    },

    async signup(email: string, password: string, name: string) {
      const password_hash = await hash(password, params)
      return db.insertInto('users').values({ name, email, password_hash })
        .onConflict(oc => oc.expression(sql`lower(email)`).doNothing())
        .returning(['id', 'name', 'email']).executeTakeFirst()
    },

    async login(email: string, password: string, previous?: string) {
      const user = await db.selectFrom('users').select(['id', 'name', 'email', 'password_hash'])
        .where(sql<string>`lower(email)`, '=', email).executeTakeFirst()
      const valid = await verify(user?.password_hash ?? dummyHash, password)
      if (!valid || !user) return null

      const token = randomBytes(32).toString('base64url')
      const tx = redis.multi().del(loginKey(email))
      if (previous) tx.del(sessionKey(previous))
      const result = await tx.set(sessionKey(token), user.id, 'EX', sessionSeconds).exec()
      if (!result || result.some(([error]) => error)) throw new Error('Session creation failed')
      return { token, user: { id: user.id, name: user.name, email: user.email } }
    },

    async current(token?: string) {
      const id = token && await redis.get(sessionKey(token))
      if (!id) return null
      return db.selectFrom('users').select(['id', 'name', 'email']).where('id', '=', id).executeTakeFirst()
    },

    async logout(token?: string) {
      return token && await redis.del(sessionKey(token))
    },
  }
}
