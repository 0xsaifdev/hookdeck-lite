import { sql, type Kysely } from 'kysely'
import type { Database } from '../../db/schema.ts'

type Settings = { name: string, url: string, timeout_ms?: number, max_attempts?: number, rate_limit_per_second?: number, paused?: boolean }
const controls = [
  'paused', 'rate_limit_per_second', 'consecutive_failures', 'circuit_open_until',
  sql<'closed' | 'open' | 'half_open'>`case
    when circuit_open_until is null then 'closed'
    when circuit_open_until > now() then 'open'
    else 'half_open' end`.as('circuit_state'),
  sql<boolean>`coalesce(probe_until > now(), false)`.as('probe_in_flight'),
] as const
const fields = ['id', 'workspace_id', 'name', 'url', 'timeout_ms', 'max_attempts', 'created_at', 'updated_at', ...controls] as const

export function destinationService(db: Kysely<Database>, workspace_id: string) {
  const active = () => db.selectFrom('destinations').where('workspace_id', '=', workspace_id)
    .where('deleted_at', 'is', null)
  const update = (id: string) => db.updateTable('destinations').where('workspace_id', '=', workspace_id)
    .where('id', '=', id).where('deleted_at', 'is', null)
  const get = (id: string) => active().select(fields).where('id', '=', id).executeTakeFirst()

  // Shared locks keep the source and destination active until link changes commit.
  const source = (id: string) => db.selectFrom('sources').select('id').where('workspace_id', '=', workspace_id)
    .where('id', '=', id).where('deleted_at', 'is', null).forShare().executeTakeFirst()

  return {
    get,
    list: () => active().select(fields).orderBy('created_at', 'desc').orderBy('id').execute(),
    create: (input: Settings) => db.insertInto('destinations').values({ ...input, workspace_id })
      .returning([...fields, 'signing_nonce']).executeTakeFirstOrThrow(),
    rotate: (id: string) => update(id).set({ signing_nonce: sql<string>`gen_random_uuid()` })
      .returning(['id', 'signing_nonce']).executeTakeFirst(),
    edit: (id: string, input: Partial<Settings>) => update(id).set(input).returning(fields).executeTakeFirst(),
    async remove(id: string) {
      const removed = await update(id).set({ deleted_at: sql<Date>`now()`, paused: true })
        .returning('id').executeTakeFirst()
      if (removed) await db.deleteFrom('source_destinations').where('workspace_id', '=', workspace_id)
        .where('destination_id', '=', id).execute()
      return removed
    },
    async linked(source_id: string) {
      if (!await source(source_id)) return
      const ids = db.selectFrom('source_destinations').select('destination_id')
        .where('workspace_id', '=', workspace_id).where('source_id', '=', source_id)
      return active().select(fields).where('id', 'in', ids).orderBy('id').execute()
    },
    async link(source_id: string, destination_id: string) {
      if (!await source(source_id)) return
      if (!await active().select('id').where('id', '=', destination_id).forShare().executeTakeFirst()) return
      return await db.insertInto('source_destinations').values({ workspace_id, source_id, destination_id })
        .onConflict(oc => oc.doNothing()).returningAll().executeTakeFirst() ?? 'duplicate'
    },
    async unlink(source_id: string, destination_id: string) {
      if (!await source(source_id)) return
      return db.deleteFrom('source_destinations').where('workspace_id', '=', workspace_id)
        .where('source_id', '=', source_id).where('destination_id', '=', destination_id)
        .returning('destination_id').executeTakeFirst()
    },
    async health(id: string) {
      const control = await active().where('id', '=', id).select(controls).executeTakeFirst()
      if (!control) return
      const attempts = db.selectFrom('delivery_attempts as a')
        .innerJoin('deliveries as d', 'd.id', 'a.delivery_id')
        .where('a.workspace_id', '=', workspace_id).where('d.workspace_id', '=', workspace_id)
        .where('d.destination_id', '=', id)
        .where('a.attempted_at', '>=', sql<Date>`now() - interval '24 hours'`)
      const stats = await attempts.select([
        sql<number>`count(*)::int`.as('attempts'),
        sql<number>`count(*) filter (where a.status_code between 200 and 299)::int`.as('successful'),
      ]).executeTakeFirstOrThrow()
      const last = await attempts.where(eb => eb.or([
        eb('a.status_code', 'is', null), eb('a.status_code', '<', 200), eb('a.status_code', '>=', 300),
      ])).select(['a.status_code', 'a.error', 'a.attempted_at'])
        .orderBy('a.attempted_at', 'desc').orderBy('a.id', 'desc').executeTakeFirst()
      return { ...control, ...stats, success_rate: stats.attempts ? stats.successful / stats.attempts : null, last_error: last ?? null }
    },
  }
}
