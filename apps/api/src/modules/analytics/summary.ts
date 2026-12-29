import { sql } from 'kysely'
import type { Scope } from '../events/query.ts'
import { latest } from '../events/query.ts'

export async function summary({ db, workspace }: Scope) {
  const { rows } = await sql`
    with attempts as materialized (
      select d.destination_id, a.status_code, a.duration_ms, a.error,
        coalesce(a.status_code between 200 and 299, false) as ok
      from delivery_attempts a join deliveries d on d.workspace_id = a.workspace_id and d.id = a.delivery_id
      where a.workspace_id = ${workspace} and a.attempted_at >= now() - interval '24 hours'
    ), totals as (
      select count(*)::int as attempts, count(*) filter (where not ok)::int as failed_attempts,
        avg(ok::int)::float8 as success_rate from attempts
    ), receivers as (
      select r.id as destination_id, r.name, count(a.destination_id)::int as attempts,
        avg(a.ok::int)::float8 as success_rate,
        percentile_cont(0.95) within group (order by a.duration_ms) as p95_ms
      from destinations r left join attempts a on a.destination_id = r.id
      where r.workspace_id = ${workspace} and r.deleted_at is null group by r.id
    ), errors as (
      select error, count(*)::int as count from attempts
      where not ok and error is not null group by error order by count desc, error limit 10
    ), hours as (
      select date_trunc('hour', received_at) as hour, count(*)::int as events
      from events where workspace_id = ${workspace} and received_at >= now() - interval '24 hours'
      group by 1
    )
    select totals.*, coalesce((select sum(events) from hours), 0)::int as events_received,
      (select count(*)::int from deliveries d where d.workspace_id = ${workspace} and d.status = 'dead'
        and ${latest}) as dead_letters,
      coalesce((select json_agg(receivers order by name, destination_id) from receivers), '[]') destinations,
      coalesce((select json_agg(errors order by count desc, error) from errors), '[]') common_errors,
      coalesce((select json_agg(hours order by hour) from hours), '[]') hourly
    from totals
  `.execute(db)
  return rows[0]
}
