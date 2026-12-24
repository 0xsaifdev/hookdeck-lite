import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create table destinations (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id) on delete cascade,
      name text not null,
      url text not null,
      timeout_ms integer not null default 10000,
      max_attempts integer not null default 8,
      paused boolean not null default false,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      deleted_at timestamptz,
      unique (workspace_id, id),
      check (timeout_ms > 0),
      check (max_attempts > 0)
    );

    create index destinations_created_at_idx on destinations (workspace_id, created_at DESC);
    create index destinations_active_idx on destinations (workspace_id) WHERE deleted_at IS NULL;

    create trigger destinations_updated_at before update on destinations
      for each row execute function set_updated_at();
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`drop table destinations`.execute(db)
}
