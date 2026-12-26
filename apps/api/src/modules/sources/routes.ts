import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { sql, type Kysely } from 'kysely'
import { z } from 'zod'
import type { Database } from '../../db/schema.ts'
import { sourceService } from './service.ts'

export interface SourceConfig {
  encryptionKey: Buffer
  ingestBaseUrl: string
}

interface Options {
  db: Kysely<Database>
  config: SourceConfig
  key: string
  current: (token?: string) => Promise<{ id: string } | null | undefined>
}

const create = z.strictObject({ name: z.string().trim().min(1).max(100), enabled: z.boolean().optional() })
const edit = create.partial().refine(input => Object.keys(input).length > 0)
const uuid = z.uuid().toLowerCase()
const missing = (reply: FastifyReply) => reply.code(404).send({ code: 'NOT_FOUND', message: 'Resource not found.' })
const invalid = (reply: FastifyReply) => reply.code(400).send({ code: 'INVALID_INPUT', message: 'Invalid source input.' })
const unauthorized = (reply: FastifyReply) => reply.code(401).send({ code: 'UNAUTHORIZED', message: 'Valid credentials required.' })

export async function sourceRoutes(app: FastifyInstance, { db, config, current, key }: Options) {
  function present<T extends { id: string }>(source: T) {
    return { ...source, ingest_url: new URL('/i/' + source.id, config.ingestBaseUrl).href }
  }

  // Authorize and perform the operation in one transaction. Keep the membership
  // locked through the write so a concurrent removal cannot bypass authorization.
  type Service = ReturnType<typeof sourceService>
  function route(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string,
    run: (service: Service, id: string, body: unknown, reply: FastifyReply) => Promise<unknown>) {
    app.route<{ Params: { id: string } }>({
      method, url, bodyLimit: 8192,
      async handler(request, reply) {
        const header = uuid.safeParse(request.headers['x-workspace-id'])
        if (!header.success) return reply.code(400).send({ code: 'INVALID_WORKSPACE', message: 'X-Workspace-Id must be a UUID.' })
        const workspace = header.data
        const id = request.params.id?.toLowerCase()
        if (url !== '/' && !uuid.safeParse(id).success) return invalid(reply)
        const authorization = request.headers.authorization
        const user = authorization === undefined ? await current(request.cookies[key]) : null
        return db.transaction().execute(async tx => {
          if (authorization !== undefined) {
            const token = /^Bearer (\S+)$/i.exec(authorization)?.[1]
            if (!token || url !== '/') return unauthorized(reply)
            const apiKey = await tx.updateTable('api_keys').set({ last_used_at: sql<Date>`now()` })
              .where('workspace_id', '=', workspace).where('revoked_at', 'is', null)
              .where('key_hash', '=', createHash('sha256').update(token).digest('hex'))
              .where(eb => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', sql<Date>`now()`)]))
              .returning('id').executeTakeFirst()
            if (!apiKey) return unauthorized(reply)
          } else {
            if (!user) return unauthorized(reply)
            const membership = await tx.selectFrom('memberships').select('role').where('workspace_id', '=', workspace)
              .where('user_id', '=', user.id).forShare().executeTakeFirst()
            if (!membership) return missing(reply)
            if (method !== 'GET' && membership.role !== 'owner') {
              return reply.code(403).send({ code: 'OWNER_REQUIRED', message: 'Workspace owner required.' })
            }
          }
          return run(sourceService(tx, workspace, config.encryptionKey), id, request.body, reply)
        })
      },
    })
  }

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
