import { sql, type Kysely } from 'kysely'
import type { Database } from '../../../api/src/db/schema.ts'

type Db = Kysely<Database>

// Short batches let workers share cleanup without locking the entire event table.
export async function retention(db: Db, stopping = () => false) {
  let redacted = 0
  let removed = 0
  while (!stopping()) {
    const result = await sql`
      with expired as (
        select e.id, e.workspace_id from events e join workspaces w on w.id = e.workspace_id
        where e.payload_deleted_at is null
          and extract(epoch from now() - e.received_at) > w.retention_days::bigint * 86400
        order by e.received_at, e.id limit 500 for update of e skip locked
      )
      update events e set body = null, headers = null, payload_deleted_at = now()
      from expired x where e.id = x.id and e.workspace_id = x.workspace_id
    `.execute(db)
    redacted += Number(result.numAffectedRows)
    if (!result.numAffectedRows) break
  }
  while (!stopping()) {
    const result = await sql`
      with expired as (
        select e.id, e.workspace_id from events e join workspaces w on w.id = e.workspace_id
        where e.payload_deleted_at is not null
          and extract(epoch from now() - e.received_at) > w.metadata_retention_days::bigint * 86400
          and not exists (select 1 from deliveries d where d.workspace_id = e.workspace_id
            and d.event_id = e.id and d.status = 'delivering' and d.lease_until > now())
        order by e.received_at, e.id limit 100 for update of e skip locked
      )
      delete from events e using expired x where e.id = x.id and e.workspace_id = x.workspace_id
    `.execute(db)
    removed += Number(result.numAffectedRows)
    if (!result.numAffectedRows) break
  }
  return { redacted, removed }
}

// Health is derived from live history. Release abandoned probes without fabricating
// a successful delivery or overriding an owner's manual pause.
export async function reconcileHealth(db: Db) {
  return db.updateTable('destinations').set({ probe_lease_id: null, probe_until: null })
    .where('deleted_at', 'is', null).where('probe_until', '<=', sql<Date>`now()`)
    .where('circuit_open_until', 'is not', null).executeTakeFirst()
}

export function scheduleMaintenance(db: Db) {
  let hour = ''
  let day = ''
  let stopping = false
  let timer: NodeJS.Timeout
  async function tick() {
    const now = new Date().toISOString()
    try {
      if (hour !== now.slice(0, 13)) {
        await reconcileHealth(db)
        hour = now.slice(0, 13)
      }
      if (day !== now.slice(0, 10)) {
        const counts = await retention(db, () => stopping)
        console.log('Retention cleanup', counts)
        day = now.slice(0, 10)
      }
    } catch {
      console.error('Maintenance failed. Retrying in one minute.')
    } finally {
      if (!stopping) timer = setTimeout(() => { running = tick() }, 60000)
    }
  }
  let running = tick()
  return async () => {
    stopping = true
    clearTimeout(timer)
    await running
  }
}
