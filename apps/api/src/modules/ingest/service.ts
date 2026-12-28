import { sql, type Kysely } from 'kysely'
import type { Database } from '../../db/schema.ts'
import { verifySourceSignature } from '../sources/secrets.ts'

interface Webhook {
  sourceId: string
  senderId?: string
  timestamp?: string
  signature: Buffer
  body: Buffer
  headers: Record<string, string | string[]>
  contentType?: string
}

export function ingest(db: Kysely<Database>, encryptionKey: Buffer, hook: Webhook) {
  return db.transaction().execute(async tx => {
    // A public source URL identifies the tenant. Never trust a sender-supplied workspace.
    const source = await tx.selectFrom('sources')
      .select(['id', 'workspace_id', 'enabled', 'deleted_at', 'secret_encrypted',
        'previous_secret_encrypted', 'previous_secret_expires_at'])
      .where('id', '=', hook.sourceId).where('deleted_at', 'is', null)
      .forShare().executeTakeFirst()
    if (!source) return 'missing'
    if (!source.enabled) return 'disabled'

    if (!verifySourceSignature(encryptionKey, source, hook.body, hook.signature, hook)) return 'invalid'

    const { workspace_id, id: source_id } = source
    // The partial unique index arbitrates simultaneous retries from the same sender.
    const event = await tx.insertInto('events').values({
      workspace_id, source_id, sender_event_id: hook.senderId ?? null,
      headers: hook.headers, content_type: hook.contentType ?? null,
      body: hook.body, payload_size_bytes: hook.body.length,
    }).onConflict(oc => oc.columns(['source_id', 'sender_event_id'])
      .where('sender_event_id', 'is not', null).doNothing())
      .returning('id').executeTakeFirst()

    if (!event) {
      const existing = await tx.selectFrom('events').select('id')
        .where('workspace_id', '=', workspace_id).where('source_id', '=', source_id)
        .where('sender_event_id', '=', hook.senderId!).executeTakeFirstOrThrow()
      return { event_id: existing.id, duplicate: true }
    }

    // Snapshot current routes and retry limits in one statement, including paused targets.
    const jobs = await tx.insertInto('deliveries')
      .columns(['workspace_id', 'event_id', 'destination_id', 'max_attempts'])
      .expression(tx.selectFrom('source_destinations as link')
        .innerJoin('destinations as d', 'd.id', 'link.destination_id')
        .where('link.workspace_id', '=', workspace_id).where('link.source_id', '=', source_id)
        .where('d.workspace_id', '=', workspace_id).where('d.deleted_at', 'is', null)
        .select(['d.workspace_id', sql<string>`${event.id}::uuid`.as('event_id'),
          'd.id as destination_id', 'd.max_attempts']))
      .executeTakeFirst()
    if (jobs.numInsertedOrUpdatedRows) {
      await tx.updateTable('events').set({ status: 'queued' })
        .where('workspace_id', '=', workspace_id).where('id', '=', event.id).execute()
    }
    return { event_id: event.id, duplicate: false }
  })
}
