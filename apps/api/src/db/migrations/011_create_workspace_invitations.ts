import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create table workspace_invitations (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id) on delete cascade,
      user_id uuid not null references users(id) on delete cascade,
      created_at timestamptz not null default now(),
      unique (workspace_id, user_id)
    );
    create index workspace_invitations_user_idx on workspace_invitations (user_id, created_at desc);
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`drop table workspace_invitations`.execute(db)
}
