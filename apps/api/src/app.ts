import Fastify from 'fastify'

export function buildApp(checkDependencies: () => Promise<void>, logger = true) {
  const app = Fastify({ logger })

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
