import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { Database } from '../../db/schema.ts'
import { ingest } from './service.ts'

const signature = z.string().regex(/^(?:sha256=)?[a-fA-F0-9]{64}$/)
const senderId = z.string().regex(/^[\x21-\x2b\x2d-\x7e]{1,255}$/).optional()
const timestamp = z.string().regex(/^[0-9]{1,12}$/).optional()
const excluded = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-hookdeck-signature|x-workspace-id)$/i

function storedHeaders(raw: string[]) {
  const headers: Record<string, string | string[]> = Object.create(null)
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i]!.toLowerCase()
    if (excluded.test(name)) continue
    const value = raw[i + 1]!
    const current = headers[name]
    if (current === undefined) headers[name] = value
    else if (Array.isArray(current)) current.push(value)
    else headers[name] = [current, value]
  }
  return headers
}

function fail(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ error: { code, message, requestId: reply.request.id } })
}

export async function ingestRoutes(app: FastifyInstance, { db, encryptionKey }: {
  db: Kysely<Database>, encryptionKey: Buffer
}) {
  // Scope the raw parser to ingest. Management routes still receive parsed JSON.
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => done(null, body))
  app.setErrorHandler((error, request, reply) => {
    const status = (error as { statusCode?: number }).statusCode
    if (status === 413) return fail(reply, 413, 'PAYLOAD_TOO_LARGE', 'Payload exceeds 1 MiB.')
    if (status && status >= 400 && status < 500) return fail(reply, status, 'INVALID_REQUEST', 'Invalid webhook request.')
    request.log.error('Webhook ingestion failed')
    return fail(reply, 503, 'INGEST_UNAVAILABLE', 'Unable to confirm storage. Retry later.')
  })

  async function receive(request: FastifyRequest<{ Params: { sourceId: string }, Body: Buffer }>, reply: FastifyReply) {
    const sourceId = request.params.sourceId
    if (!z.uuid().safeParse(sourceId).success) return fail(reply, 404, 'SOURCE_NOT_FOUND', 'Source not found.')
    const sig = signature.safeParse(request.headers['x-hookdeck-signature'])
    const time = timestamp.safeParse(request.headers['x-hookdeck-timestamp'])
    const id = senderId.safeParse(request.headers['x-hookdeck-event-id'])
    if (!sig.success) return fail(reply, 401, 'INVALID_SIGNATURE', 'A valid webhook signature is required.')
    if (!time.success || (time.data && Math.abs(Math.floor(Date.now() / 1000) - Number(time.data)) > 300)) {
      return fail(reply, 401, 'INVALID_TIMESTAMP', 'Timestamp must be within five minutes of server time.')
    }
    if (!id.success) return fail(reply, 400, 'INVALID_EVENT_ID', 'Invalid sender event ID.')

    const result = await ingest(db, encryptionKey, {
      sourceId, signature: Buffer.from(sig.data.replace(/^sha256=/, ''), 'hex'),
      senderId: id.data, timestamp: time.data, body: request.body ?? Buffer.alloc(0),
      headers: storedHeaders(request.raw.rawHeaders), contentType: request.headers['content-type'],
    })
    if (result === 'missing') return fail(reply, 404, 'SOURCE_NOT_FOUND', 'Source not found.')
    if (result === 'disabled') return fail(reply, 403, 'SOURCE_DISABLED', 'Source is disabled.')
    if (result === 'invalid') return fail(reply, 401, 'INVALID_SIGNATURE', 'The webhook signature did not match.')
    return reply.code(202).send(result)
  }

  for (const url of ['/i/:sourceId', '/ingest/:sourceId']) {
    app.post<{ Params: { sourceId: string }, Body: Buffer }>(url, { bodyLimit: 1024 * 1024 }, receive)
  }
}
