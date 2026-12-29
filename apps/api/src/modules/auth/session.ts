import { eventRoutes } from '../events/routes.ts'
import { destinationRoutes } from '../destinations/routes.ts'
import { sourceRoutes, type SourceConfig } from '../sources/routes.ts'
import cookie from '@fastify/cookie'
import type { FastifyInstance } from 'fastify'
import type { Redis } from 'ioredis'
import type { Kysely } from 'kysely'
import { authRoutes } from './routes.ts'
import { workspaceRoutes } from '../workspaces/routes.ts'
import type { Database } from '../../db/schema.ts'
import { createAuthService } from './service.ts'

export interface AuthOptions {
  db: Kysely<Database>
  redis: Redis
  secure: boolean
  sources?: SourceConfig
  allowHttpDestinations?: boolean
}

export async function sessionRoutes(app: FastifyInstance, { db, redis, secure, sources, allowHttpDestinations = false }: AuthOptions) {
  await app.register(cookie)
  const service = await createAuthService(db, redis)
  const key = secure ? '__Host-session' : 'session'
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    // Custom headers require a browser preflight. Keep these routes same-origin.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && (request.headers['x-csrf-protection'] !== '1'
      || request.headers['sec-fetch-site'] === 'cross-site')) {
      return reply.code(403).send({ code: 'CSRF', message: 'Same-origin request with X-CSRF-Protection: 1 required.' })
    }
  })

  app.setErrorHandler((error, request, reply) => {
    const status = (error as Error & { statusCode?: number }).statusCode
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ code: 'INVALID_REQUEST', message: 'Invalid request body.' })
    }
    request.log.error('Session API request failed')
    if (request.url.startsWith('/v1/auth/')) {
      return reply.code(503).send({ code: 'AUTH_UNAVAILABLE', message: 'Authentication temporarily unavailable.' })
    }
    return reply.code(503).send({ code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable.' })
  })

  app.register(authRoutes, { prefix: '/auth', service, key, secure })
  app.register(eventRoutes, { db, current: service.current, key })
  if (sources) app.register(destinationRoutes, { encryptionKey: sources.encryptionKey, db, current: service.current, key, allowHttp: allowHttpDestinations })
  if (sources) app.register(sourceRoutes, { prefix: '/sources', db, config: sources, current: service.current, key })
  app.register(async protectedRoutes => {
    protectedRoutes.decorateRequest('userId', '')
    protectedRoutes.addHook('onRequest', async (request, reply) => {
      const user = await service.current(request.cookies[key])
      if (!user) return reply.code(401).send({ code: 'UNAUTHORIZED', message: 'A valid session is required.' })
      request.userId = user.id
    })
    protectedRoutes.register(workspaceRoutes, { prefix: '/workspaces', db })
  })
}

declare module 'fastify' {
  interface FastifyRequest {
    userId: string
  }
}
