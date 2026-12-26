import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { workspaceRoute, type WorkspaceAuth } from '../auth/workspace-route.ts'
import { sourceService } from './service.ts'

export interface SourceConfig {
  encryptionKey: Buffer
  ingestBaseUrl: string
}

const create = z.strictObject({ name: z.string().trim().min(1).max(100), enabled: z.boolean().optional() })
const edit = create.partial().refine(input => Object.keys(input).length > 0)
const missing = (reply: FastifyReply) => reply.code(404).send({ code: 'NOT_FOUND', message: 'Resource not found.' })
const invalid = (reply: FastifyReply) => reply.code(400).send({ code: 'INVALID_INPUT', message: 'Invalid source input.' })

export async function sourceRoutes(app: FastifyInstance, { config, ...auth }: WorkspaceAuth & { config: SourceConfig }) {
  function present<T extends { id: string }>(source: T) {
    return { ...source, ingest_url: new URL('/i/' + source.id, config.ingestBaseUrl).href }
  }

  const route = workspaceRoute(app, auth, (tx, workspace) => sourceService(tx, workspace, config.encryptionKey))

  route('GET', '/', async service => ({ sources: (await service.list()).map(present) }))
  route('POST', '/', async (service, _, body, reply) => {
    const input = create.safeParse(body)
    if (!input.success) return invalid(reply)
    const { source, signing_secret } = await service.create(input.data)
    reply.code(201)
    return { source: present(source), signing_secret }
  })
  route('GET', '/:id', async (service, id, _, reply) => {
    const source = await service.get(id)
    return source ? { source: present(source) } : missing(reply)
  })
  route('PATCH', '/:id', async (service, id, body, reply) => {
    const input = edit.safeParse(body)
    if (!input.success) return invalid(reply)
    const source = await service.edit(id, input.data)
    return source ? { source: present(source) } : missing(reply)
  })
  route('POST', '/:id/rotate-secret', async (service, id, body, reply) => {
    if (body !== undefined && !z.strictObject({}).safeParse(body).success) return invalid(reply)
    const result = await service.rotate(id)
    if (!result) return missing(reply)
    if (result === 'pending') {
      return reply.code(409).send({ code: 'ROTATION_PENDING', message: 'Previous signing secret is still valid.' })
    }
    return { source: present(result.source), signing_secret: result.signing_secret }
  })
  route('DELETE', '/:id', async (service, id, _, reply) =>
    await service.remove(id) ? { success: true } : missing(reply))
}
