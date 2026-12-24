import 'tsx/esm' // Kysely loads migration files outside Vitest's transformer.
import { randomUUID } from 'node:crypto'
import { NO_MIGRATIONS, sql } from 'kysely'
import { expect, test } from 'vitest'
import { createDatabase } from '../../src/db.ts'
import { createMigrator } from '../../src/db/migrator.ts'

const url = process.env.TEST_DATABASE_URL

test.skipIf(!url)('migrations enforce routing, deduplication and replay constraints', async () => {
  const schema = 'test_' + randomUUID().replaceAll('-', '')
  const admin = createDatabase(url!)
  const scoped = new URL(url!)
  scoped.searchParams.set('options', '-c search_path=' + schema)
  const db = createDatabase(scoped.href)
  const migrator = createMigrator(db, schema)
  try {
    await admin.schema.createSchema(schema).execute()
    const up = await migrator.migrateToLatest()
    expect(up.error).toBeUndefined()
    expect(up.results?.length).toBeGreaterThanOrEqual(10)
    expect((await migrator.migrateToLatest()).results).toEqual([])

    const user = { name: 'Owner', email: 'owner@example.org', password_hash: 'test' }
    const { id: created_by } = await db.insertInto('users').values(user).returning('id').executeTakeFirstOrThrow()
    await expect(db.insertInto('users').values({ ...user, email: user.email.toUpperCase() })
      .execute()).rejects.toMatchObject({ code: '23505' })

    const workspace = (name: string) => db.insertInto('workspaces').values({ name, created_by })
      .returning('id').executeTakeFirstOrThrow()
    const { id: workspace_id } = await workspace('A')
    const other = await workspace('B')
    const { id: source_id } = await db.insertInto('sources')
      .values({ workspace_id, name: 'S', secret_encrypted: Buffer.from('test') })
      .returning('id').executeTakeFirstOrThrow()
    const { id: destination_id } = await db.insertInto('destinations')
      .values({ workspace_id, name: 'D', url: 'https://example.org' })
      .returning('id').executeTakeFirstOrThrow()
    const route = { workspace_id, source_id, destination_id }
    await db.insertInto('source_destinations').values(route).execute()
    await expect(db.insertInto('source_destinations').values({ ...route, workspace_id: other.id })
      .execute()).rejects.toMatchObject({ code: '23503' })

    const event = { workspace_id, source_id, sender_event_id: 'ext', payload_size_bytes: 1, body: Buffer.from([255]) }
    const { id: event_id } = await db.insertInto('events').values(event).returning('id').executeTakeFirstOrThrow()
    await expect(db.insertInto('events').values(event).execute()).rejects.toMatchObject({ code: '23505' })
    const delivery = { workspace_id, event_id, destination_id }
    const original = await db.insertInto('deliveries').values(delivery).returningAll().executeTakeFirstOrThrow()
    expect(original).toMatchObject({ status: 'queued', max_attempts: 8, attempt_count: 0 })
    await expect(db.insertInto('deliveries').values(delivery).execute()).rejects.toMatchObject({ code: '23505' })
    await db.insertInto('deliveries').values({ ...delivery, replay_of_id: original.id }).execute()
    const attempt = { workspace_id, delivery_id: original.id, attempt_no: 1, duration_ms: 100 }
    await db.insertInto('delivery_attempts').values(attempt).execute()
    await expect(db.insertInto('delivery_attempts').values(attempt).execute()).rejects.toMatchObject({ code: '23505' })
    await expect(db.insertInto('delivery_attempts').values({ ...attempt, attempt_no: 2, status_code: 600 })
      .execute()).rejects.toMatchObject({ code: '23514' })

    const down = await migrator.migrateTo(NO_MIGRATIONS)
    expect(down.error).toBeUndefined()
    expect(down.results).toHaveLength(up.results!.length)
    expect((await migrator.migrateToLatest()).error).toBeUndefined()
  } finally {
    await db.destroy()
    await sql`drop schema if exists ${sql.id(schema)} cascade`.execute(admin)
    await admin.destroy()
  }
}, 15000)
