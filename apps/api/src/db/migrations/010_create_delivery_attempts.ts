import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create table delivery_attempts (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id) on delete cascade,
      delivery_id uuid not null,
      attempt_no integer not null,
      status_code smallint,
      error text,
      duration_ms integer not null,
      attempted_at timestamptz not null default now(),
      unique (delivery_id, attempt_no),
      check (attempt_no > 0),
      check (duration_ms >= 0),
      check (status_code BETWEEN 100 AND 599),
      foreign key (workspace_id, delivery_id) REFERENCES deliveries(workspace_id, id) on delete cascade
    );

    create index delivery_attempts_attempted_at_idx on delivery_attempts (workspace_id, attempted_at DESC);
    create index delivery_attempts_delivery_id_attempted_at_idx on delivery_attempts (workspace_id, delivery_id, attempted_at DESC);
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`drop table delivery_attempts`.execute(db)
}
