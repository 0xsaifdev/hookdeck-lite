import { destinationSecret } from './signing.ts'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { workspaceRoute, type WorkspaceAuth } from '../auth/workspace-route.ts'
import { destinationService } from './service.ts'
import { validateDestination } from './url.ts'

const create = z.strictObject({
  name: z.string().trim().min(1).max(100),
  url: z.string().trim().max(2048),
  timeout_ms: z.int32().positive().optional(),
  max_attempts: z.int32().positive().optional(),
  rate_limit_per_second: z.int().min(1).max(10000).optional(),
  paused: z.boolean().optional(),
})
const update = create.partial().refine(input => Object.keys(input).length > 0)
const link = z.strictObject({ destination_id: z.uuid() })
const invalid = (reply: FastifyReply) => reply.code(400).send({ code: 'INVALID_INPUT', message: 'Invalid destination input.' })
const missing = (reply: FastifyReply) => reply.code(404).send({ code: 'NOT_FOUND', message: 'Resource not found.' })
const unsafe = (reply: FastifyReply) => reply.code(400).send({
  code: 'INVALID_DESTINATION_URL', message: 'Use an HTTPS URL resolving only to public addresses.',
})

export async function destinationRoutes(app: FastifyInstance, { allowHttp, encryptionKey, ...auth }: WorkspaceAuth & { allowHttp: boolean, encryptionKey: Buffer }) {
  const route = workspaceRoute(app, auth, destinationService)
  route('GET', '/destinations', async service => ({ destinations: await service.list() }), true)
  route('POST', '/destinations', async (service, _, body, reply) => {
    const input = create.safeParse(body)
    if (!input.success) return invalid(reply)
    const url = await validateDestination(input.data.url, allowHttp)
    if (!url) return unsafe(reply)
    const { signing_nonce, ...destination } = await service.create({ ...input.data, url })
    reply.code(201)
    return { destination, signing_secret: destinationSecret(encryptionKey, destination.id, signing_nonce) }
  }, true)
  route('POST', '/destinations/:id/rotate-secret', async (service, id, _, reply) => {
    const rotated = await service.rotate(id)
    if (!rotated) return missing(reply)
    return { signing_secret: destinationSecret(encryptionKey, rotated.id, rotated.signing_nonce) }
  })
  route('GET', '/destinations/:id', async (service, id, _, reply) => {
    const destination = await service.get(id)
    return destination ? { destination } : missing(reply)
  })
  route('PATCH', '/destinations/:id', async (service, id, body, reply) => {
    const input = update.safeParse(body)
    if (!input.success) return invalid(reply)
    if (input.data.url !== undefined) {
      const url = await validateDestination(input.data.url, allowHttp)
      if (!url) return unsafe(reply)
      input.data.url = url
    }
    const destination = await service.edit(id, input.data)
    return destination ? { destination } : missing(reply)
  }, true)
  route('DELETE', '/destinations/:id', async (service, id, _, reply) =>
    await service.remove(id) ? { success: true } : missing(reply))
  route('GET', '/destinations/:id/health', async (service, id, _, reply) => {
    const health = await service.health(id)
    return health ? { health } : missing(reply)
  })
  route('GET', '/sources/:id/destinations', async (service, id, _, reply) => {
    const destinations = await service.linked(id)
    return destinations ? { destinations } : missing(reply)
  })
  route('POST', '/sources/:id/destinations', async (service, id, body, reply) => {
    const input = link.safeParse(body)
    if (!input.success) return invalid(reply)
    const result = await service.link(id, input.data.destination_id)
    if (!result) return missing(reply)
    if (result === 'duplicate') return reply.code(409).send({ code: 'ALREADY_LINKED', message: 'Destination already linked.' })
    reply.code(201)
    return { link: result }
  })
  route('DELETE', '/sources/:id/destinations/:target', async (service, id, _, reply, target) =>
    await service.unlink(id, target) ? { success: true } : missing(reply))
}
