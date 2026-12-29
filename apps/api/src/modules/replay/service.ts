import { sql } from 'kysely'
import { z } from 'zod'
import { eventConditions, filterFields, latest, validRange, type Scope } from '../events/query.ts'

export const singleReplay = z.strictObject({ destination: z.uuid().optional() })
export const bulkReplay = z.strictObject({
  ...filterFields,
  status: z.enum(['failed', 'dead', 'delivered']).default('failed'),
  confirm: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).refine(validRange)

type Selection = {
  event_count: number
  delivery_count: number
  confirmation: string
  queued: number
}

export async function replay({ db, workspace }: Scope, query: z.infer<typeof bulkReplay> | z.infer<typeof singleReplay>, id?: string) {
  const bulk = 'status' in query
  const confirm = bulk ? query.confirm : undefined
  if (id || confirm) {
    // Serialize overlapping replays. Re-evaluate the selection after acquiring the lock.
    await sql`select pg_advisory_xact_lock(hashtextextended(${workspace}, 0))`.execute(db)
  }
  if (id) {
    const event = await db.selectFrom('events').where('workspace_id', '=', workspace).where('id', '=', id)
      .select(['id', sql<boolean>`body is not null`.as('available')]).forUpdate().executeTakeFirst()
    if (!event) return 'missing'
    if (!event.available) return 'expired'
  }
  const conditions = [
    eventConditions(workspace, query), latest,
    sql`e.body is not null and e.payload_deleted_at is null and r.deleted_at is null`,
  ]
  if (id) conditions.push(sql`e.id = ${id}`)
  if (query.destination) conditions.push(sql`d.destination_id = ${query.destination}`)
  // Retrying jobs already have scheduled work. Never enqueue a second live job for the same target.
  conditions.push(bulk ? sql`d.status = ${query.status === 'delivered' ? 'delivered' : 'dead'}`
    : sql`d.status in ('delivered','dead')`)

  const selection = sql`
    select d.id, d.event_id, d.destination_id, r.max_attempts, r.url
    from events e
    join deliveries d on d.workspace_id = e.workspace_id and d.event_id = e.id
    join destinations r on r.workspace_id = d.workspace_id and r.id = d.destination_id
    where ${sql.join(conditions, sql` and `)}
  `
  const preview = sql`
    select count(distinct event_id)::int event_count, count(*)::int delivery_count,
      encode(sha256(convert_to(coalesce(string_agg(
        json_build_array(id, destination_id, max_attempts, url)::text, ',' order by id), ''), 'UTF8')), 'hex') confirmation
    from targets
  `
  if (bulk && !confirm) {
    const { rows } = await sql<Selection>`with targets as (${selection}) ${preview}`.execute(db)
    return { ...rows[0]!, queued: 0 }
  }
  const { rows } = await sql<Selection>`
    with targets as materialized (${selection} order by e.id for update of e),
    counts as (${preview}),
    jobs as (
      insert into deliveries (workspace_id, event_id, destination_id, replay_of_id, max_attempts)
      select ${workspace}, t.event_id, t.destination_id, t.id, t.max_attempts
      from targets t cross join counts c where ${confirm ? sql`c.confirmation = ${confirm}` : sql`true`}
      returning event_id
    ), changed as (
      update events set status = 'queued' where workspace_id = ${workspace}
        and id in (select event_id from jobs)
    )
    select counts.*, (select count(*)::int from jobs) queued from counts
  `.execute(db)
  const result = rows[0]!
  if (confirm && confirm !== result.confirmation) return 'changed'
  return result.queued ? result : 'unavailable'
}
