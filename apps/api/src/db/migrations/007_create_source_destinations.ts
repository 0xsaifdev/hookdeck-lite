import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create table source_destinations (
      workspace_id uuid not null references workspaces(id) on delete cascade,
      source_id uuid not null,
      destination_id uuid not null,
      created_at timestamptz not null default now(),
      primary key (workspace_id, source_id, destination_id),
      foreign key (workspace_id, source_id) REFERENCES sources(workspace_id, id) on delete cascade,
      foreign key (workspace_id, destination_id) REFERENCES destinations(workspace_id, id) on delete cascade
    );

    create index source_destinations_destination_id_source_id_idx on source_destinations (workspace_id, destination_id, source_id);
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`drop table source_destinations`.execute(db)
}
