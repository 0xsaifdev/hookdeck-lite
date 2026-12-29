import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { sql, type Kysely } from 'kysely'
import { z } from 'zod'
import type { Database } from '../../db/schema.ts'

export interface WorkspaceAuth {
  db: Kysely<Database>
  key: string
  current: (token?: string) => Promise<{ id: string } | null | undefined>
}

const uuid = z.uuid().toLowerCase()
const missing = (reply: FastifyReply) => reply.code(404).send({ code: 'NOT_FOUND', message: 'Resource not found.' })
const unauthorized = (reply: FastifyReply) => reply.code(401).send({ code: 'UNAUTHORIZED', message: 'Valid credentials required.' })

export function workspaceRoute<Service>(app: FastifyInstance, { db, current, key }: WorkspaceAuth,
  service: (tx: Kysely<Database>, workspace: string) => Service) {
  // Authorize and perform the operation in one transaction. Keep the membership
  // locked through the write so a concurrent removal cannot bypass authorization.
  return function route(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string,
    run: (service: Service, id: string, body: unknown, reply: FastifyReply, target: string) => Promise<unknown>,
    allowKey = url === '/', allowMemberWrite = false) {
    app.route<{ Params: { id: string, target: string } }>({
      method, url, bodyLimit: 8192,
      async handler(request, reply) {
        const header = uuid.safeParse(request.headers['x-workspace-id'])
        if (!header.success) return reply.code(400).send({ code: 'INVALID_WORKSPACE', message: 'X-Workspace-Id must be a UUID.' })
        const workspace = header.data
        const id = request.params.id?.toLowerCase()
        const target = request.params.target?.toLowerCase()
        if ((id && !uuid.safeParse(id).success) || (target && !uuid.safeParse(target).success)) {
          return reply.code(400).send({ code: 'INVALID_INPUT', message: 'Invalid resource ID.' })
        }
        const authorization = request.headers.authorization
        const user = authorization === undefined ? await current(request.cookies[key]) : null
        return db.transaction().execute(async tx => {
          if (authorization !== undefined) {
            const token = /^Bearer (\S+)$/i.exec(authorization)?.[1]
            if (!token || !allowKey) return unauthorized(reply)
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
            if (method !== 'GET' && !allowMemberWrite && membership.role !== 'owner') {
              return reply.code(403).send({ code: 'OWNER_REQUIRED', message: 'Workspace owner required.' })
            }
          }
          return run(service(tx, workspace), id, request.body, reply, target)
        })
      },
    })
  }
}
