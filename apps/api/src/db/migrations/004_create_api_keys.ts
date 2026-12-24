import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create table api_keys (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id) on delete cascade,
      name text not null,
      key_prefix text not null,
      key_hash text not null unique,
      created_by uuid not null references users(id),
      last_used_at timestamptz,
      expires_at timestamptz,
      revoked_at timestamptz,
      created_at timestamptz not null default now()
    );

    create index api_keys_created_at_idx on api_keys (workspace_id, created_at DESC);
    create index api_keys_created_by_idx on api_keys (created_by);
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`drop table api_keys`.execute(db)
}
