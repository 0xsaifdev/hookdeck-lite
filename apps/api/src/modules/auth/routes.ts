import cookie from '@fastify/cookie'
import type { FastifyInstance } from 'fastify'
import type { Redis } from 'ioredis'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { Database } from '../../db/schema.ts'
import { createAuthService, sessionSeconds } from './service.ts'

export interface AuthOptions {
  db: Kysely<Database>
  redis: Redis
  secure: boolean
}

const login = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(1).max(256),
})
const signup = login.extend({
  name: z.string().trim().min(1).max(100).optional(),
  password: z.string().min(15).max(256),
})
const unauthorized = { code: 'UNAUTHORIZED', message: 'A valid session is required.' }

export async function authRoutes(app: FastifyInstance, { db, redis, secure }: AuthOptions) {
  await app.register(cookie)
  const service = await createAuthService(db, redis)
  const key = secure ? '__Host-session' : 'session'
  const options = { path: '/', secure, httpOnly: true, sameSite: 'strict' } as const

  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    // Custom headers require a browser preflight. Keep these routes same-origin.
    if (request.method === 'POST' && (request.headers['x-csrf-protection'] !== '1'
      || request.headers['sec-fetch-site'] === 'cross-site')) {
      return reply.code(403).send({ code: 'CSRF', message: 'Same-origin request with X-CSRF-Protection: 1 required.' })
    }
  })

  app.setErrorHandler((error, request, reply) => {
    const status = (error as Error & { statusCode?: number }).statusCode
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ code: 'INVALID_REQUEST', message: 'Invalid request body.' })
    }
    request.log.error('Authentication service failed')
    return reply.code(503).send({ code: 'AUTH_UNAVAILABLE', message: 'Authentication temporarily unavailable.' })
  })

  app.post('/signup', { bodyLimit: 8192 }, async (request, reply) => {
    const input = signup.safeParse(request.body)
    if (!input.success) return reply.code(400).send({
      code: 'INVALID_INPUT', message: 'Use a valid email, a 15–256 character password and an optional 1–100 character name.',
    })
    const wait = await service.limit(request.ip)
    if (wait) return reply.header('Retry-After', wait).code(429).send({ code: 'RATE_LIMIT', message: 'Try again later.' })
    const { email, password, name } = input.data
    const user = await service.signup(email, password, name ?? email.slice(0, email.indexOf('@')))
    if (!user) return reply.code(409).send({ code: 'EMAIL_TAKEN', message: 'Email already registered.' })
    return reply.code(201).send({ user })
  })

  app.post('/login', { bodyLimit: 8192 }, async (request, reply) => {
    const input = login.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ code: 'INVALID_INPUT', message: 'Email and password required.' })
    const { email, password } = input.data
    const wait = await service.limit(request.ip, email)
    if (wait) return reply.header('Retry-After', wait).code(429).send({ code: 'RATE_LIMIT', message: 'Try again later.' })
    const result = await service.login(email, password, request.cookies[key])
    if (!result) return reply.code(401).send({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' })
    reply.setCookie(key, result.token, { ...options, maxAge: sessionSeconds })
    return { user: result.user }
  })

  app.get('/me', async (request, reply) => {
    const user = await service.current(request.cookies[key])
    if (!user) return reply.code(401).send(unauthorized)
    return { user }
  })

  app.post('/logout', async (request, reply) => {
    const removed = await service.logout(request.cookies[key])
    reply.clearCookie(key, options)
    if (!removed) return reply.code(401).send(unauthorized)
    return { success: true }
  })
}
