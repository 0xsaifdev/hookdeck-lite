import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create table events (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id) on delete cascade,
      source_id uuid not null,
      sender_event_id text,
      headers jsonb,
      body bytea,
      content_type text,
      payload_size_bytes integer not null,
      status text not null default 'received',
      received_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      payload_deleted_at timestamptz,
      unique (workspace_id, id),
      check (payload_size_bytes >= 0),
      foreign key (workspace_id, source_id) REFERENCES sources(workspace_id, id),
      check (status in ('received', 'partially_delivered', 'queued', 'delivering', 'retrying', 'delivered', 'dead'))
    );

    create unique index events_dedup_idx on events (source_id, sender_event_id) WHERE sender_event_id IS NOT NULL;
    create index events_received_at_id_idx on events (workspace_id, received_at DESC, id DESC);
    create index events_source_id_received_at_id_idx on events (workspace_id, source_id, received_at DESC, id DESC);
    create index events_status_received_at_id_idx on events (workspace_id, status, received_at DESC, id DESC);
    create index events_retention_idx on events (workspace_id, received_at) WHERE payload_deleted_at IS NULL;

    create trigger events_updated_at before update on events
      for each row execute function set_updated_at();
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`drop table events`.execute(db)
}
