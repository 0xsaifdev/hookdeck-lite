import type { Kysely } from 'kysely'
import type { Database } from '../../db/schema.ts'

type Db = Kysely<Database>
export type Settings = { name?: string, retention_days?: number, metadata_retention_days?: number }

export function visibleWorkspaces(db: Db, userId: string) {
  return db.selectFrom('workspaces as w')
    .innerJoin('memberships as m', 'm.workspace_id', 'w.id')
    .where('m.user_id', '=', userId).selectAll('w').select('m.role')
}

export function createWorkspace(db: Db, userId: string, settings: Settings & { name: string }) {
  return db.transaction().execute(async tx => {
    const workspace = await tx.insertInto('workspaces').values({ ...settings, created_by: userId })
      .returningAll().executeTakeFirstOrThrow()
    await tx.insertInto('memberships').values({
      workspace_id: workspace.id, user_id: userId, role: 'owner',
    }).execute()
    return { ...workspace, role: 'owner' }
  })
}

export function acceptInvitation(db: Db, userId: string, id: string) {
  return db.transaction().execute(async tx => {
    // Lock the same workspace as invite/revoke before consuming the pending row.
    const pending = await tx.selectFrom('workspace_invitations as i')
      .innerJoin('workspaces as w', 'w.id', 'i.workspace_id')
      .where('i.id', '=', id).where('i.user_id', '=', userId)
      .select('i.workspace_id').forUpdate('w').executeTakeFirst()
    if (!pending) return
    const invitation = await tx.deleteFrom('workspace_invitations')
      .where('workspace_id', '=', pending.workspace_id).where('id', '=', id).where('user_id', '=', userId)
      .returning(['workspace_id', 'user_id']).executeTakeFirst()
    if (!invitation) return
    await tx.insertInto('memberships').values({ ...invitation, role: 'member' }).execute()
    return visibleWorkspaces(tx, userId).where('w.id', '=', invitation.workspace_id).executeTakeFirstOrThrow()
  })
}
