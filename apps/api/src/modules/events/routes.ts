import { Readable } from 'node:stream'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { workspaceRoute, type WorkspaceAuth } from '../auth/workspace-route.ts'
import { bulkReplay, replay, singleReplay } from '../replay/service.ts'
import { summary } from '../analytics/summary.ts'
import { csv, decodeCursor, detail, exportQuery, listQuery, page, type Scope } from './query.ts'

const invalid = (reply: FastifyReply) => reply.code(400).send({ code: 'INVALID_INPUT', message: 'Invalid filters or cursor.' })
const missing = (reply: FastifyReply) => reply.code(404).send({ code: 'NOT_FOUND', message: 'Event not found.' })

export async function eventRoutes(app: FastifyInstance, auth: WorkspaceAuth) {
  const route = workspaceRoute(app, auth, (db, workspace) => ({ db, workspace }))
  async function list(scope: Scope, reply: FastifyReply, dead = false) {
    const input = listQuery.safeParse(reply.request.query)
    if (!input.success) return invalid(reply)
    const query = input.data
    if (dead) query.status = 'dead'
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined
    if (cursor === null || (cursor && cursor[2] !== query.sort)) return invalid(reply)
    const events = await page(scope, query, query.limit + 1, cursor)
    const more = events.length > query.limit
    if (more) events.pop()
    const last = events.at(-1)
    const next_cursor = more && last
      ? Buffer.from(JSON.stringify([last.received_at, last.id, query.sort])).toString('base64url') : null
    return { events, next_cursor }
  }
  route('GET', '/events', (scope, _, __, reply) => list(scope, reply), true)
  route('GET', '/events/dead-letter', (scope, _, __, reply) => list(scope, reply, true), true)
  route('GET', '/events/:id', async (scope, id, _, reply) => await detail(scope, id) ?? missing(reply), true)
  route('GET', '/events/export', async ({ workspace }, _, __, reply) => {
    const input = exportQuery.safeParse(reply.request.query)
    if (!input.success) return invalid(reply)
    reply.type('text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="events.csv"')
    // The authorization transaction finishes before Fastify reads the stream.
    return Readable.from(csv({ db: auth.db, workspace }, input.data), { objectMode: false })
  }, true)
  route('GET', '/analytics/summary', async scope => ({ summary: await summary(scope) }), true)
  async function queue(scope: Scope, id: string | undefined, body: unknown, reply: FastifyReply) {
    const input = (id ? singleReplay : bulkReplay).safeParse(body ?? {})
    if (!input.success) return invalid(reply)
    const result = await replay(scope, input.data, id)
    if (result === 'missing') return missing(reply)
    if (result === 'expired') return reply.code(410).send({ code: 'PAYLOAD_EXPIRED', message: 'Payload no longer available.' })
    if (result === 'changed') return reply.code(409).send({ code: 'PREVIEW_CHANGED', message: 'Preview the selection again.' })
    if (result === 'unavailable') return reply.code(409).send({ code: 'NO_TARGETS', message: 'No eligible deliveries.' })
    reply.code(result.queued ? 202 : 200)
    return result
  }
  route('POST', '/events/:id/replay', queue, true, true)
  route('POST', '/events/replay', (scope, _, body, reply) => queue(scope, undefined, body, reply), true, true)
}
