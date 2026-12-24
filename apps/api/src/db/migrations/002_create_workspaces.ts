import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create table workspaces (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      retention_days integer not null default 30,
      metadata_retention_days integer not null default 90,
      created_by uuid not null references users(id),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      check (retention_days > 0),
      check (metadata_retention_days >= retention_days)
    );

    create index workspaces_created_by_idx on workspaces (created_by);

    create trigger workspaces_updated_at before update on workspaces
      for each row execute function set_updated_at();
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`drop table workspaces`.execute(db)
}
