import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    alter table destinations
      add column rate_limit_per_second integer not null default 50 check (rate_limit_per_second between 1 and 10000),
      add column consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
      add column circuit_epoch uuid not null default gen_random_uuid(),
      add column circuit_open_until timestamptz,
      add column probe_lease_id uuid,
      add column probe_until timestamptz,
      add constraint destination_probe_lease check (
        (probe_lease_id is null) = (probe_until is null)
        and (probe_until is null or circuit_open_until is not null)
      );
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`
    alter table destinations
      drop column rate_limit_per_second, drop column consecutive_failures,
      drop column circuit_epoch, drop column circuit_open_until,
      drop column probe_lease_id, drop column probe_until;
  `.execute(db)
}
