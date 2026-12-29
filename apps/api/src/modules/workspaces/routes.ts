import { createHash, randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Kysely, Selectable } from 'kysely'
import { z } from 'zod'
import type { Database } from '../../db/schema.ts'
import { acceptInvitation, createWorkspace, visibleWorkspaces } from './service.ts'

const days = z.int32().positive()
const settings = z.strictObject({
  name: z.string().trim().min(1).max(100),
  retention_days: days.optional(),
  metadata_retention_days: days.optional(),
})
const update = settings.partial().refine(value => Object.keys(value).length > 0)
const invite = z.strictObject({ user_id: z.uuid() })
const invalid = (reply: FastifyReply) => reply.code(400).send({ code: 'INVALID_INPUT', message: 'Invalid workspace input.' })
const missing = (reply: FastifyReply) => reply.code(404).send({ code: 'NOT_FOUND', message: 'Resource not found.' })
const conflict = (reply: FastifyReply) => reply.code(409).send({ code: 'ALREADY_INVITED_OR_MEMBER', message: 'Already invited or a member.' })

export async function workspaceRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  app.get('/', async request => ({
    workspaces: await visibleWorkspaces(db, request.userId).orderBy('w.created_at', 'desc').orderBy('w.id').execute(),
  }))

  app.post('/', async (request, reply) => {
    const input = settings.safeParse(request.body)
    if (!input.success || (input.data.retention_days ?? 30) > (input.data.metadata_retention_days ?? 90)) {
      return invalid(reply)
    }
    const workspace = await createWorkspace(db, request.userId, input.data)
    return reply.code(201).send({ workspace })
  })

  app.get('/invitations', async request => ({
    invitations: await db.selectFrom('workspace_invitations as i')
      .innerJoin('workspaces as w', 'w.id', 'i.workspace_id')
      .where('i.user_id', '=', request.userId)
      .select(['i.id', 'i.workspace_id', 'w.name', 'i.created_at']).orderBy('i.created_at', 'desc').execute(),
  }))

  app.post<{ Params: { id: string } }>('/invitations/:id/accept', async (request, reply) => {
    if (!z.uuid().safeParse(request.params.id).success) return invalid(reply)
    const workspace = await acceptInvitation(db, request.userId, request.params.id)
    if (!workspace) return missing(reply)
    return { workspace }
  })

  // Serialize settings and membership changes on the workspace row. Check the
  // current role inside the transaction before reading member data or writing.
  type Context = {
    userId: string
    tx: Kysely<Database>
    id: string
    body: unknown
    target: string
    reply: FastifyReply
    workspace: Selectable<Database['workspaces']> & { role: 'owner' | 'member' }
  }
  function scoped(method: 'GET' | 'PATCH' | 'POST' | 'DELETE', url: string, access: 'owner' | 'member',
    run: (context: Context) => Promise<unknown>) {
    app.route<{ Params: { id: string, target: string } }>({
      method, url,
      async handler(request, reply) {
        const { id, target } = request.params
        if (!z.uuid().safeParse(id).success || (target && !z.uuid().safeParse(target).success)) return invalid(reply)
        return db.transaction().execute(async tx => {
          const query = visibleWorkspaces(tx, request.userId).where('w.id', '=', id)
          const workspace = await (access === 'owner' ? query.forUpdate('w') : query).executeTakeFirst()
          if (!workspace) return missing(reply)
          if (access === 'owner' && workspace.role !== 'owner') {
            return reply.code(403).send({ code: 'OWNER_REQUIRED', message: 'Workspace owner required.' })
          }
          return run({ userId: request.userId, tx, id, body: request.body, target, reply, workspace })
        })
      },
    })
  }

  scoped('GET', '/:id', 'member', async ({ workspace }) => ({ workspace }))

  scoped('PATCH', '/:id', 'owner', async ({ tx, id, body, workspace, reply }) => {
    const input = update.safeParse(body)
    if (!input.success) return invalid(reply)
    const next = { ...workspace, ...input.data }
    if (next.retention_days > next.metadata_retention_days) return invalid(reply)
    const updated = await tx.updateTable('workspaces').set(input.data).where('id', '=', id)
      .returningAll().executeTakeFirstOrThrow()
    return { workspace: { ...updated, role: workspace.role } }
  })

  scoped('GET', '/:id/members', 'member', async ({ tx, id }) => ({
    members: await tx.selectFrom('memberships as m').innerJoin('users as u', 'u.id', 'm.user_id')
      .where('m.workspace_id', '=', id).select(['m.user_id', 'm.role', 'u.name']).orderBy('m.created_at').execute(),
  }))

  scoped('DELETE', '/:id/members/:target', 'owner', async ({ tx, id, target, reply }) => {
    const removed = await tx.deleteFrom('memberships').where('workspace_id', '=', id)
      .where('user_id', '=', target).where('role', '=', 'member').executeTakeFirst()
    if (!removed.numDeletedRows) return missing(reply)
    return { success: true }
  })

  scoped('POST', '/:id/invitations', 'owner', async ({ tx, id, body, reply }) => {
    const input = invite.safeParse(body)
    if (!input.success) return invalid(reply)
    const { user_id } = input.data
    if (!await tx.selectFrom('users').select('id').where('id', '=', user_id).executeTakeFirst()) return missing(reply)
    const member = await tx.selectFrom('memberships').select('role').where('workspace_id', '=', id)
      .where('user_id', '=', user_id).executeTakeFirst()
    if (member) return conflict(reply)
    const invitation = await tx.insertInto('workspace_invitations').values({ workspace_id: id, user_id })
      .onConflict(oc => oc.columns(['workspace_id', 'user_id']).doNothing()).returningAll().executeTakeFirst()
    if (!invitation) return conflict(reply)
    reply.code(201)
    return { invitation }
  })

  scoped('GET', '/:id/invitations', 'owner', async ({ tx, id }) => ({
    invitations: await tx.selectFrom('workspace_invitations').where('workspace_id', '=', id).selectAll().execute(),
  }))

  scoped('DELETE', '/:id/invitations/:target', 'owner', async ({ tx, id, target, reply }) => {
    const result = await tx.deleteFrom('workspace_invitations').where('workspace_id', '=', id)
      .where('id', '=', target).executeTakeFirst()
    if (!result.numDeletedRows) return missing(reply)
    return { success: true }
  })

  const keyFields = ['id', 'name', 'key_prefix', 'created_at', 'last_used_at', 'expires_at'] as const
  scoped('GET', '/:id/keys', 'owner', async ({ tx, id }) => ({
    keys: await tx.selectFrom('api_keys').select(keyFields).where('workspace_id', '=', id)
      .where('revoked_at', 'is', null).orderBy('created_at', 'desc').execute(),
  }))

  scoped('POST', '/:id/keys', 'owner', async ({ tx, id, body, reply, userId }) => {
    const input = settings.pick({ name: true }).safeParse(body)
    if (!input.success) return invalid(reply)
    const token = 'hdl_' + randomBytes(32).toString('base64url')
    const key = await tx.insertInto('api_keys').values({
      workspace_id: id, name: input.data.name, created_by: userId,
      key_prefix: token.slice(0, 10), key_hash: createHash('sha256').update(token).digest('hex'),
    }).returning(keyFields).executeTakeFirstOrThrow()
    reply.code(201)
    return { key, token }
  })

  scoped('DELETE', '/:id/keys/:target', 'owner', async ({ tx, id, target, reply }) => {
    const result = await tx.updateTable('api_keys').set({ revoked_at: new Date() })
      .where('workspace_id', '=', id).where('id', '=', target).where('revoked_at', 'is', null).executeTakeFirst()
    return result.numUpdatedRows ? { success: true } : missing(reply)
  })
}
