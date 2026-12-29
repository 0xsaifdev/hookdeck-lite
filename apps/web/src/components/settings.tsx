import { useState } from 'react'
import { api, useAction, useData, type Named, type Workspace } from '../lib/api'
import { Alert, CopyText, Loading, Name, Secret } from './ui'

type Member = { user_id: string; name: string; role: string }
type Key = Named & { key_prefix: string; last_used_at: string | null }

export function Settings({ workspace: w, user }: { workspace: Workspace; user: Named }) {
  const base = 'workspaces/' + w.id
  const owner = w.role === 'owner'
  const members = useData<{ members: Member[] }>(base + '/members')
  const invites = useData<{ invitations: { id: string; user_id: string }[] }>(
    owner ? base + '/invitations' : '',
  )
  const keys = useData<{ keys: Key[] }>(owner ? base + '/keys' : '')
  const [secret, reveal] = useState('')
  const a = useAction()
  const invite = useAction()
  const issue = useAction()
  function remove(path: string, label: string, action: typeof a, reload: () => void) {
    return (
      <button
        disabled={action.busy}
        onClick={() =>
          confirm(label + '?') &&
          action.run(async () => {
            await api(base + path, '', 'DELETE')
            reload()
          })
        }
      >
        {label}
      </button>
    )
  }
  return (
    <>
      <section>
        <h2>Workspace</h2>
        <CopyText text={w.id} />
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const values = new FormData(e.currentTarget)
            const retention_days = Number(values.get('payload'))
            const metadata_retention_days = Number(values.get('metadata'))
            a.run(async () => {
              if (retention_days > metadata_retention_days)
                throw Error('Metadata must last at least as long as payloads.')
              if (
                (retention_days < w.retention_days || metadata_retention_days < w.metadata_retention_days) &&
                !confirm('Shorter retention can permanently delete existing data. Continue?')
              )
                return
              await api(base, '', 'PATCH', {
                name: values.get('name'),
                retention_days,
                metadata_retention_days,
              })
              location.reload()
            })
          }}
        >
          <fieldset disabled={!owner}>
            <Name value={w.name} />
            <div className="row">
              <label>
                Payload retention (days)
                <input
                  name="payload"
                  type="number"
                  min="1"
                  max="2147483647"
                  required
                  defaultValue={w.retention_days}
                />
              </label>
              <label>
                Metadata retention (days)
                <input
                  name="metadata"
                  type="number"
                  min="1"
                  max="2147483647"
                  required
                  defaultValue={w.metadata_retention_days}
                />
              </label>
            </div>
          </fieldset>
          <Alert {...a} />
          {owner && (
            <button className="primary" disabled={a.busy}>
              Save changes
            </button>
          )}
        </form>
      </section>
      <section>
        <h2>Members</h2>
        <p>Your user ID</p>
        <CopyText text={user.id} />
        {!members.data ? (
          <Loading error={members.error} />
        ) : (
          members.data.members.map((m) => (
            <div key={m.user_id} className="item between">
              <b>
                {m.name} · {m.role}
              </b>
              {owner &&
                m.role === 'member' &&
                remove('/members/' + m.user_id, 'Remove member', invite, members.reload)}
            </div>
          ))
        )}
        {owner && (
          <>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                const form = e.currentTarget
                const body = Object.fromEntries(new FormData(form))
                invite.run(async () => {
                  await api(base + '/invitations', '', 'POST', body)
                  form.reset()
                  invites.reload()
                }, 'Invitation sent.')
              }}
            >
              <label>
                Existing user ID
                <input name="user_id" required pattern="[0-9a-fA-F\-]{36}" />
              </label>
              <button disabled={invite.busy}>Invite member</button>
            </form>
            <Alert error={invite.error || invites.error} notice={invite.notice} />
            {invites.data?.invitations.map((i) => (
              <div key={i.id} className="item between">
                <code>{i.user_id}</code>
                {remove('/invitations/' + i.id, 'Cancel invitation', invite, invites.reload)}
              </div>
            ))}
          </>
        )}
      </section>
      {owner && (
        <section>
          <h2>API keys</h2>
          <p>
            Keys can access event payloads, replay deliveries and create destinations. Revoke unused keys.
          </p>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              const form = e.currentTarget
              const body = Object.fromEntries(new FormData(form))
              issue.run(async () => {
                const result = await api<{ token: string }>(base + '/keys', '', 'POST', body)
                reveal(result.token)
                form.reset()
                keys.reload()
              })
            }}
          >
            <Name />
            <button disabled={issue.busy} className="primary">
              Create key
            </button>
          </form>
          <Alert {...issue} />
          <Secret value={secret} close={() => reveal('')} />
          {!keys.data ? (
            <Loading error={keys.error} />
          ) : !keys.data.keys.length ? (
            <p>No API keys yet. Create one above for a trusted integration.</p>
          ) : (
            keys.data.keys.map((k) => (
              <div className="between item" key={k.id}>
                <b>{k.name}</b>
                <code>{k.key_prefix}…</code>
                {remove('/keys/' + k.id, 'Revoke key', issue, () => {
                  reveal('')
                  keys.reload()
                })}
              </div>
            ))
          )}
        </section>
      )}
    </>
  )
}
