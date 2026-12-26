import { randomUUID } from 'node:crypto'
import { sql, type Kysely } from 'kysely'
import type { Database } from '../../db/schema.ts'
import { issueSecret } from './secrets.ts'

const fields = ['id', 'workspace_id', 'name', 'enabled', 'secret_rotated_at',
  'previous_secret_expires_at', 'created_at', 'updated_at'] as const

export function sourceService(db: Kysely<Database>, workspace_id: string, key: Buffer) {
  const active = () => db.selectFrom('sources').select(fields)
    .where('workspace_id', '=', workspace_id).where('deleted_at', 'is', null)
  const update = (id: string) => db.updateTable('sources').where('workspace_id', '=', workspace_id)
    .where('id', '=', id).where('deleted_at', 'is', null)

  return {
    list: () => active().orderBy('created_at', 'desc').orderBy('id').execute(),
    get: (id: string) => active().where('id', '=', id).executeTakeFirst(),
    async create(input: { name: string, enabled?: boolean }) {
      const id = randomUUID()
      const { signing_secret, encrypted } = issueSecret(key, { workspace_id, id })
      const source = await db.insertInto('sources').values({ ...input, workspace_id, id, secret_encrypted: encrypted })
        .returning(fields).executeTakeFirstOrThrow()
      return { source, signing_secret }
    },
    edit: (id: string, input: { name?: string, enabled?: boolean }) =>
      update(id).set(input).returning(fields).executeTakeFirst(),
    async rotate(id: string) {
      const { signing_secret, encrypted } = issueSecret(key, { workspace_id, id })
      // One UPDATE copies the previous value and prevents overlapping rotations.
      const source = await update(id).where(eb => eb.or([
        eb('previous_secret_expires_at', 'is', null),
        eb('previous_secret_expires_at', '<=', sql<Date>`now()`),
      ])).set({
        previous_secret_encrypted: sql<Buffer>`secret_encrypted`,
        secret_encrypted: encrypted,
        secret_rotated_at: sql<Date>`now()`,
        previous_secret_expires_at: sql<Date>`now() + interval '24 hours'`,
      }).returning(fields).executeTakeFirst()
      if (source) return { source, signing_secret }
      return await active().where('id', '=', id).executeTakeFirst() ? 'pending' : undefined
    },
    async remove(id: string) {
      const removed = await update(id).set({ enabled: false, deleted_at: sql<Date>`now()` })
        .returning('id').executeTakeFirst()
      if (removed) await db.deleteFrom('source_destinations').where('workspace_id', '=', workspace_id)
        .where('source_id', '=', id).execute()
      return removed
    },
  }
}
