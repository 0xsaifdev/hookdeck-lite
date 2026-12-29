import { ingestRoutes } from './modules/ingest/routes.ts'
import { sessionRoutes, type AuthOptions } from './modules/auth/session.ts'
import Fastify from 'fastify'

export function buildApp(checkDependencies: () => Promise<void>, logger = true, auth?: AuthOptions, trustProxy = false) {
  const app = Fastify({ logger, trustProxy: trustProxy ? (_address, hop) => hop === 0 : false })
  if (auth) app.register(sessionRoutes, { ...auth, prefix: '/v1' })
  if (auth?.sources) app.register(ingestRoutes, { db: auth.db, encryptionKey: auth.sources.encryptionKey })

  const health = async () => ({ status: 'ok' })
  app.get('/healthz', health)
  app.get('/health', health)
  app.get('/healthg', health)
  app.get('/readyz', async (request, reply) => {
    try {
      await checkDependencies()
      return { status: 'ready' }
    } catch (err) {
      request.log.warn({ err }, 'Dependency check failed')
      return reply.code(503).send({ status: 'unavailable' })
    }
  })

  return app
}
