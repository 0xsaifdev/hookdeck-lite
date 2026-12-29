import { useState } from 'react'
import { Plus } from 'lucide-react'
import { api, useData, useAction, type Workspace, type Destination, type Source } from '../lib/api'
import { Alert, Badge, CopyText, Empty, Loading, Name, Secret } from './ui'

function Links({ source, w }: { source: Source; w: Workspace }) {
  const path = 'sources/' + source.id + '/destinations'
  const linked = useData<{ destinations: Destination[] }>(path, w.id)
  const all = useData<{ destinations: Destination[] }>('destinations', w.id)
  const a = useAction()
  if (!linked.data || !all.data) return <Loading error={linked.error || all.error} />
  return (
    <section>
      <h2>Route {source.name} to destinations</h2>
      <Alert {...a} />
      {!all.data.destinations.length && (
        <Empty>
          Create a receiver first.<a href="/destinations">Manage destinations</a>
        </Empty>
      )}
      {all.data.destinations.map((d) => {
        const on = linked.data!.destinations.some((x) => x.id === d.id)
        return (
          <div className="between item" key={d.id}>
            <b>{d.name}</b>
            {w.role === 'owner' ? (
              <button
                disabled={a.busy}
                onClick={() =>
                  a.run(async () => {
                    if (on) await api(path + '/' + d.id, w.id, 'DELETE')
                    else await api(path, w.id, 'POST', { destination_id: d.id })
                    linked.reload()
                  })
                }
              >
                {on ? 'Unlink' : 'Link'}
              </button>
            ) : on ? (
              'Linked'
            ) : (
              'Unlinked'
            )}
          </div>
        )
      })}
    </section>
  )
}

export function Endpoints({ workspace: w, sources }: { workspace: Workspace; sources: boolean }) {
  const path = sources ? 'sources' : 'destinations'
  const label = sources ? 'source' : 'destination'
  const owner = w.role === 'owner'
  const { data, error, reload } = useData<{ sources: Source[]; destinations: Destination[] }>(path, w.id)
  const [edit, open] = useState<Source | Destination | null>()
  const [routing, route] = useState<Source>()
  const [secret, reveal] = useState('')
  const a = useAction()
  const d = edit && 'url' in edit ? edit : null
  const create = owner && (
    <button
      className="primary"
      onClick={() => {
        open(null)
        route(undefined)
      }}
    >
      <Plus />
      New {label}
    </button>
  )
  if (!data) return <Loading error={error} />
  const rows = data[path]
  return (
    <>
      <Secret value={secret} close={() => reveal('')} />
      <div className="between">
        <p>
          {sources
            ? 'Receive signed webhooks and route them to your receivers.'
            : 'Configure delivery endpoints and retry limits.'}
        </p>
        {edit === undefined && rows.length > 0 && create}
      </div>
      {edit !== undefined && (
        <section>
          <h2>
            {edit ? 'Edit' : 'New'} {label}
          </h2>
          <form
            key={edit?.id}
            onSubmit={(e) => {
              e.preventDefault()
              const form = new FormData(e.currentTarget)
              const values = sources
                ? {}
                : {
                    url: form.get('url'),
                    timeout_ms: Number(form.get('timeout')),
                    max_attempts: Number(form.get('attempts')),
                    rate_limit_per_second: Number(form.get('rate')),
                  }
              a.run(async () => {
                const result = await api<{ signing_secret?: string; source?: Source }>(
                  path + (edit ? '/' + edit.id : ''),
                  w.id,
                  edit ? 'PATCH' : 'POST',
                  { name: form.get('name'), ...values },
                )
                if (result.signing_secret) reveal(result.signing_secret)
                if (result.source) route(result.source)
                open(undefined)
                reload()
              }, 'Saved.')
            }}
          >
            <Name value={edit?.name} />
            {!sources && (
              <>
                <label>
                  Receiver URL
                  <input
                    name="url"
                    type="url"
                    placeholder="https://example.com/hooks"
                    defaultValue={d?.url}
                    maxLength={2048}
                    required
                  />
                </label>
                <div className="row">
                  <label>
                    Timeout (ms)
                    <input
                      type="number"
                      name="timeout"
                      min="1"
                      max="2147483647"
                      defaultValue={d?.timeout_ms ?? 10000}
                      required
                    />
                  </label>
                  <label>
                    Max attempts
                    <input
                      type="number"
                      name="attempts"
                      min="1"
                      max="2147483647"
                      defaultValue={d?.max_attempts ?? 8}
                      required
                    />
                  </label>
                  <label>
                    Requests per second
                    <input
                      type="number"
                      name="rate"
                      min="1"
                      max="10000"
                      defaultValue={d?.rate_limit_per_second ?? 50}
                      required
                    />
                  </label>
                </div>
              </>
            )}
            <div className="row">
              <button disabled={a.busy} className="primary">
                Save {label}
              </button>
              <button type="button" onClick={() => open(undefined)}>
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}
      <Alert error={a.error || error} notice={a.notice} />
      {routing && <Links key={routing.id} source={routing} w={w} />}
      {!rows.length ? (
        edit === undefined && (
          <Empty>
            No {path} yet. {owner ? create : 'Ask an owner to create one.'}
          </Empty>
        )
      ) : (
        <section className="scroll">
          <table>
            <thead>
              <tr>
                <th>Name & URL</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => {
                const src = 'ingest_url' in x
                const active = src ? x.enabled : !x.paused
                const status = src
                  ? active
                    ? 'enabled'
                    : 'disabled'
                  : x.paused
                    ? 'paused'
                    : x.circuit_state !== 'closed' || x.consecutive_failures
                      ? 'unhealthy'
                      : 'healthy'
                const target = path + '/' + x.id
                return (
                  <tr key={x.id}>
                    <td>
                      <b>{x.name}</b>
                      {src ? (
                        <CopyText text={x.ingest_url} />
                      ) : (
                        <p>
                          <code>{x.url}</code>
                        </p>
                      )}
                    </td>
                    <td>
                      <Badge value={status} />
                    </td>
                    <td>
                      <div className="row">
                        {src && (
                          <button
                            onClick={() => {
                              route(routing?.id === x.id ? undefined : x)
                              open(undefined)
                            }}
                          >
                            Routes
                          </button>
                        )}
                        {owner && (
                          <>
                            <button
                              onClick={() => {
                                open(x)
                                route(undefined)
                              }}
                            >
                              Edit
                            </button>
                            <button
                              disabled={a.busy}
                              onClick={() =>
                                a.run(async () => {
                                  await api(
                                    target,
                                    w.id,
                                    'PATCH',
                                    src ? { enabled: !active } : { paused: active },
                                  )
                                  reload()
                                })
                              }
                            >
                              {src ? (active ? 'Disable' : 'Enable') : active ? 'Pause' : 'Resume'}
                            </button>
                            <button
                              disabled={a.busy}
                              onClick={() =>
                                confirm(
                                  'Rotate the signing secret for ' + x.name + '? Update your integration.',
                                ) &&
                                a.run(async () => {
                                  reveal(
                                    (
                                      await api<{ signing_secret: string }>(
                                        target + '/rotate-secret',
                                        w.id,
                                        'POST',
                                      )
                                    ).signing_secret,
                                  )
                                })
                              }
                            >
                              Rotate secret
                            </button>
                            <button
                              disabled={a.busy}
                              onClick={() =>
                                confirm('Delete ' + x.name + ' and its routes?') &&
                                a.run(async () => {
                                  await api(target, w.id, 'DELETE')
                                  open(undefined)
                                  route(undefined)
                                  reload()
                                })
                              }
                            >
                              Delete
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      )}
    </>
  )
}
