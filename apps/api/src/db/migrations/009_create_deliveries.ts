import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create table deliveries (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id) on delete cascade,
      event_id uuid not null,
      destination_id uuid not null,
      replay_of_id uuid,
      status text not null default 'queued',
      attempt_count integer not null default 0,
      max_attempts integer not null default 8,
      next_attempt_at timestamptz default now(),
      last_attempt_at timestamptz,
      delivered_at timestamptz,
      dead_at timestamptz,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (workspace_id, id),
      check (attempt_count >= 0),
      check (max_attempts > 0),
      check (attempt_count <= max_attempts),
      foreign key (workspace_id, event_id) REFERENCES events(workspace_id, id) on delete cascade,
      foreign key (workspace_id, destination_id) REFERENCES destinations(workspace_id, id),
      foreign key (workspace_id, replay_of_id) REFERENCES deliveries(workspace_id, id),
      check (status in ('queued', 'delivering', 'retrying', 'delivered', 'dead'))
    );

    create unique index deliveries_original_idx on deliveries (workspace_id, event_id, destination_id) WHERE replay_of_id IS NULL;
    create index deliveries_event_id_idx on deliveries (workspace_id, event_id);
    create index deliveries_destination_id_status_idx on deliveries (workspace_id, destination_id, status);
    create index deliveries_destination_id_created_at_idx on deliveries (workspace_id, destination_id, created_at DESC);
    create index deliveries_status_created_at_idx on deliveries (workspace_id, status, created_at DESC);
    create index deliveries_replay_of_id_idx on deliveries (replay_of_id);
    create index deliveries_due_idx on deliveries (next_attempt_at, id) WHERE status IN ('queued', 'retrying');
    create index deliveries_dead_idx on deliveries (workspace_id, dead_at DESC) WHERE status = 'dead';

    create trigger deliveries_updated_at before update on deliveries
      for each row execute function set_updated_at();
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`drop table deliveries`.execute(db)
}
