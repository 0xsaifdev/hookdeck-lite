import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    alter table destinations add column signing_nonce uuid not null default gen_random_uuid();
    alter table deliveries
      add column lease_id uuid,
      add column lease_until timestamptz,
      add constraint delivery_lease_pair check ((lease_id is null) = (lease_until is null));
    create index deliveries_recovery_idx on deliveries (lease_until) where status = 'delivering';
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`
    drop index deliveries_recovery_idx;
    alter table deliveries drop column lease_id, drop column lease_until;
    alter table destinations drop column signing_nonce;
  `.execute(db)
}
