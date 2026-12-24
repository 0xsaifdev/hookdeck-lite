import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create table sources (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id) on delete cascade,
      name text not null,
      secret_encrypted bytea not null,
      previous_secret_encrypted bytea,
      previous_secret_expires_at timestamptz,
      secret_rotated_at timestamptz,
      enabled boolean not null default true,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      deleted_at timestamptz,
      unique (workspace_id, id)
    );

    create index sources_created_at_idx on sources (workspace_id, created_at DESC);
    create index sources_active_idx on sources (workspace_id) WHERE deleted_at IS NULL;

    create trigger sources_updated_at before update on sources
      for each row execute function set_updated_at();
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`drop table sources`.execute(db)
}
