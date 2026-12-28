import { randomUUID } from 'node:crypto'
import { sql, type Kysely } from 'kysely'
import type { Database, DeliveryStatus } from '../../../api/src/db/schema.ts'
import type { Outcome, Send } from '../delivery/http.ts'
import { retryDelay } from '../delivery/retry.ts'

type Db = Kysely<Database>
export interface JobRef { workspace_id: string, id: string }

// The dispatcher only scans identifiers. All payload access uses the job's workspace.
export async function due(db: Db, concurrency: number) {
  const perDestination = Math.max(1, Math.floor(concurrency / 2))
  const result = await sql<JobRef>`
    with ready as (
      select d.workspace_id, d.id, coalesce(d.lease_until, d.next_attempt_at) as due_at,
        coalesce(d.status = 'delivering' and d.lease_until > now(), false) as busy,
        row_number() over (partition by d.destination_id
          order by (d.status = 'delivering' and d.lease_until > now()) desc nulls last, coalesce(d.lease_until, d.next_attempt_at), d.id) as rank
      from deliveries d
      join destinations r on r.workspace_id = d.workspace_id and r.id = d.destination_id
      where (not r.paused or r.deleted_at is not null)
        and ((d.status in ('queued','retrying') and d.next_attempt_at <= now())
          or d.status = 'delivering')
    )
    select workspace_id, id from ready where not busy and rank <= ${perDestination}
    order by rank, due_at, id limit ${concurrency * 4}
  `.execute(db)
  return result.rows
}

// Serializing on the event keeps two destinations finishing together from losing
// each other's status changes under PostgreSQL READ COMMITTED.
async function refreshEvent(tx: Db, workspace: string, event: string) {
  await tx.selectFrom('events').select('id').where('workspace_id', '=', workspace)
    .where('id', '=', event).forUpdate().executeTakeFirstOrThrow()
  await sql`
    update events set status = (
      select case
        when bool_and(status = 'delivered') then 'delivered'
        when bool_or(status = 'delivering') then 'delivering'
        when bool_or(status = 'retrying') then 'retrying'
        when bool_or(status = 'queued') then 'queued'
        when bool_or(status = 'delivered') then 'partially_delivered'
        else 'dead' end
      from deliveries where workspace_id = ${workspace} and event_id = ${event}
    ) where workspace_id = ${workspace} and id = ${event}
  `.execute(tx)
}

function claim(db: Db, ref: JobRef) {
  return db.transaction().execute(async tx => {
    const row = await tx.selectFrom('deliveries as d')
      .innerJoin('destinations as r', 'r.id', 'd.destination_id')
      .innerJoin('events as e', 'e.id', 'd.event_id')
      .where('d.workspace_id', '=', ref.workspace_id).where('r.workspace_id', '=', ref.workspace_id)
      .where('e.workspace_id', '=', ref.workspace_id).where('d.id', '=', ref.id)
      .where(sql<boolean>`((d.status in ('queued','retrying') and d.next_attempt_at <= now())
        or (d.status = 'delivering' and (d.lease_until is null or d.lease_until <= now())))`)
      .select(['d.event_id', 'd.destination_id', 'd.attempt_count', 'd.max_attempts',
        'r.url', 'r.signing_nonce', 'r.timeout_ms', 'r.paused', 'r.deleted_at',
        'e.body', 'e.content_type', 'e.headers'])
      .forUpdate('d').skipLocked().executeTakeFirst()
    if (!row || (row.paused && !row.deleted_at)) return
    const lease = randomUUID()
    const update = tx.updateTable('deliveries').where('workspace_id', '=', ref.workspace_id).where('id', '=', ref.id)
    if (row.deleted_at || row.body === null) {
      await update.set({ status: 'dead', dead_at: sql<Date>`now()`, next_attempt_at: null,
        lease_id: null, lease_until: null }).execute()
      await refreshEvent(tx, ref.workspace_id, row.event_id)
      return
    }
    await update.set({
      status: 'delivering', lease_id: lease, last_attempt_at: sql<Date>`now()`, next_attempt_at: null,
      lease_until: sql<Date>`now() + (${row.timeout_ms}::bigint + 15000) * interval '1 millisecond'`,
    }).execute()
    await refreshEvent(tx, ref.workspace_id, row.event_id)
    return { ...row, body: row.body, lease, attempt: row.attempt_count + 1 }
  })
}

export async function processDelivery(db: Db, ref: JobRef, send: Send) {
  const job = await claim(db, ref)
  if (!job) return
  const started = performance.now()
  let result: Outcome
  try {
    result = await send(job)
  } catch {
    result = { status: null, error: 'Transport failure' }
  }
  const duration_ms = Math.round(performance.now() - started)
  const success = result.status !== null && result.status >= 200 && result.status < 300
  const status: DeliveryStatus = success ? 'delivered' : job.attempt >= job.max_attempts ? 'dead' : 'retrying'
  const delay = retryDelay(job.attempt, result.status === 429 ? result.retryAfter : undefined)
  await db.transaction().execute(async tx => {
    const saved = await tx.updateTable('deliveries')
      .where('workspace_id', '=', ref.workspace_id).where('id', '=', ref.id).where('lease_id', '=', job.lease)
      .set({
        attempt_count: job.attempt, status, lease_id: null, lease_until: null,
        next_attempt_at: status === 'retrying' ? sql<Date>`now() + ${delay}::int * interval '1 millisecond'` : null,
        delivered_at: success ? sql<Date>`now()` : null,
        dead_at: status === 'dead' ? sql<Date>`now()` : null,
      }).returning('last_attempt_at').executeTakeFirst()
    if (!saved) return
    await tx.insertInto('delivery_attempts').values({
      workspace_id: ref.workspace_id, delivery_id: ref.id, attempt_no: job.attempt,
      status_code: result.status, error: result.error, duration_ms, attempted_at: saved.last_attempt_at!,
    }).execute()
    await refreshEvent(tx, ref.workspace_id, job.event_id)
  })
}
