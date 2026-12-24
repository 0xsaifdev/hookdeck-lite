import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create table memberships (
      workspace_id uuid not null references workspaces(id) on delete cascade,
      user_id uuid not null references users(id) on delete cascade,
      role text not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      primary key (workspace_id, user_id),
      check (role IN ('owner', 'member'))
    );

    create index memberships_user_id_workspace_id_idx on memberships (user_id, workspace_id);

    create trigger memberships_updated_at before update on memberships
      for each row execute function set_updated_at();
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`drop table memberships`.execute(db)
}
