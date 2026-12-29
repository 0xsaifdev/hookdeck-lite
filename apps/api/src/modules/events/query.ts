import { sql, type Kysely } from 'kysely'
import { z } from 'zod'
import type { Database, EventStatus } from '../../db/schema.ts'

const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })])
const status = z.enum(['received', 'queued', 'delivering', 'retrying', 'delivered', 'dead', 'partially_delivered', 'failed'])
export const filterFields = {
  source: z.uuid().optional(), destination: z.uuid().optional(), status: status.optional(),
  from: date.optional(), to: date.optional(),
}
export type Filters = { [K in keyof typeof filterFields]?: z.infer<typeof filterFields[K]> }
export const validRange = ({ from, to }: Filters) => !from || !to ||
  Date.parse(from) <= Date.parse(to) + (to.length === 10 ? 86399999 : 0)
const sort = z.enum(['asc', 'desc']).default('desc')
export const exportQuery = z.strictObject({ ...filterFields, sort }).refine(validRange)
export const listQuery = z.strictObject({
  ...filterFields, sort, limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(256).regex(/^[a-zA-Z0-9_-]+$/).optional(),
}).refine(validRange)

export type Db = Kysely<Database>
export type Scope = { db: Db, workspace: string }

export function eventConditions(workspace: string, f: Filters) {
  const where = [sql`e.workspace_id = ${workspace}`]
  if (f.source) where.push(sql`e.source_id = ${f.source}`)
  if (f.from) where.push(sql`e.received_at >= ${f.from.length === 10 ? new Date(f.from) : f.from}::timestamptz`)
  if (f.to) where.push(f.to.length === 10
    ? sql`e.received_at < ${new Date(Date.parse(f.to) + 86400000)}`
    : sql`e.received_at <= ${f.to}::timestamptz`)
  return sql.join(where, sql` and `)
}

// A replay supersedes its parent for status and DLQ queries, never for history.
export const latest = sql`not exists (select 1 from deliveries child
  where child.workspace_id = d.workspace_id and child.replay_of_id = d.id)`

function filter(workspace: string, f: Filters) {
  const conditions = [eventConditions(workspace, f)]
  if (f.destination || f.status === 'failed' || f.status === 'dead') {
    const targets = [sql`d.workspace_id = e.workspace_id and d.event_id = e.id`, latest]
    if (f.destination) targets.push(sql`d.destination_id = ${f.destination}`)
    if (f.status === 'failed') targets.push(sql`d.status in ('retrying', 'dead')`)
    else if (f.status && !['received', 'partially_delivered'].includes(f.status)) {
      targets.push(sql`d.status = ${f.status}`)
    }
    conditions.push(sql`exists (select 1 from deliveries d where ${sql.join(targets, sql` and `)})`)
    if (f.status === 'received' || f.status === 'partially_delivered') conditions.push(sql`e.status = ${f.status}`)
  } else if (f.status) conditions.push(sql`e.status = ${f.status}`)
  return sql.join(conditions, sql` and `)
}

const position = z.tuple([z.iso.datetime(), z.uuid(), z.enum(['asc', 'desc'])])
export function decodeCursor(value: string) {
  try {
    return position.parse(JSON.parse(Buffer.from(value, 'base64url').toString()))
  } catch {
    return null
  }
}

type Row = {
  id: string, source_id: string, sender_event_id: string | null, status: EventStatus,
  received_at: string, payload_size_bytes: number, payload_deleted_at: Date | null, content_type: string | null
}
type Query = z.infer<typeof exportQuery>
export async function page({ db, workspace }: Scope, query: Query, limit: number, cursor?: z.infer<typeof position>) {
  const ascending = query.sort === 'asc'
  const direction = ascending ? sql`asc` : sql`desc`
  const after = cursor ? sql`and (e.received_at, e.id) ${ascending ? sql`>` : sql`<`}
    (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``
  // Retain PostgreSQL microseconds. JS Date truncation would skip rows at a page boundary.
  const { rows } = await sql<Row>`
    select e.id, e.source_id, e.sender_event_id, e.status, e.payload_size_bytes, e.payload_deleted_at, e.content_type,
      to_char(e.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as received_at
    from events e where ${filter(workspace, query)} ${after}
    order by e.received_at ${direction}, e.id ${direction} limit ${limit}
  `.execute(db)
  return rows
}

export async function detail({ db, workspace }: Scope, id: string) {
  const row = await db.selectFrom('events').selectAll().where('workspace_id', '=', workspace)
    .where('id', '=', id).executeTakeFirst()
  if (!row) return
  const { body, ...metadata } = row
  const deliveries = await db.selectFrom('deliveries').where('workspace_id', '=', workspace).where('event_id', '=', id)
    .select(['id', 'destination_id', 'replay_of_id', 'status', 'attempt_count', 'max_attempts', 'next_attempt_at',
      'created_at', 'last_attempt_at', 'delivered_at', 'dead_at']).orderBy('created_at').orderBy('id').execute()
  const attempts = await db.selectFrom('delivery_attempts as a').innerJoin('deliveries as d', 'd.id', 'a.delivery_id')
    .where('a.workspace_id', '=', workspace).where('d.workspace_id', '=', workspace).where('d.event_id', '=', id)
    .selectAll('a').select('d.destination_id').orderBy('a.attempted_at').orderBy('a.id').execute()
  return { event: { ...metadata, body_base64: body?.toString('base64') ?? null }, deliveries, attempts }
}

function cell(value: unknown) {
  const text = String(value ?? '').replace(/^[\s]*[=+@-]/, match => "'" + match)
  return '"' + text.replaceAll('"', '""') + '"'
}

export async function* csv(scope: Scope, query: Query) {
  const columns = ['id', 'source_id', 'sender_event_id', 'status', 'received_at', 'payload_size_bytes', 'payload_deleted_at', 'content_type'] as const
  yield columns.join(',') + '\r\n'
  let cursor: z.infer<typeof position> | undefined
  while (true) {
    const rows = await page(scope, query, 500, cursor)
    for (const row of rows) {
      yield columns.map(key => cell(key === 'payload_deleted_at' ? row[key]?.toISOString() : row[key])).join(',') + '\r\n'
    }
    if (rows.length < 500) return
    const last = rows.at(-1)!
    cursor = [last.received_at, last.id, query.sort]
  }
}
