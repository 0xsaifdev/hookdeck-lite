import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create unique index deliveries_one_replay_idx on deliveries (workspace_id, replay_of_id)
      where replay_of_id is not null;
    create index deliveries_history_idx on deliveries (workspace_id, event_id, destination_id, created_at desc);
    create index events_cleanup_idx on events (received_at, id) where payload_deleted_at is null;
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`
    drop index events_cleanup_idx;
    drop index deliveries_history_idx;
    drop index deliveries_one_replay_idx;
  `.execute(db)
}
