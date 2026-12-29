import { useState } from 'react'
import { Download, RotateCcw } from 'lucide-react'
import { api, useAction, useData, type Named } from '../lib/api'
import { Alert, Badge, date, Empty, Loading } from './ui'

type EventRow = {
  id: string
  status: string
  sender_event_id: string | null
  source_id: string
  received_at: string
  payload_size_bytes: number
  payload_deleted_at: string | null
}
type History = {
  event: EventRow & { body_base64: string | null; headers: object | null }
  deliveries: { id: string; destination_id: string; status: string; attempt_count: number }[]
  attempts: {
    id: string
    destination_id: string
    attempt_no: number
    attempted_at: string
    status_code: number | null
    error: string | null
    duration_ms: number
  }[]
}
type Preview = { confirmation: string; event_count: number; delivery_count: number; queued: number }

export function Events({ workspace, dead }: { workspace: string; dead: boolean }) {
  const sources = useData<{ sources: Named[] }>('sources', workspace)
  const destinations = useData<{ destinations: Named[] }>('destinations', workspace)
  const [filters, set] = useState<Record<string, string>>(dead ? { status: 'dead' } : {})
  const [dirty, setDirty] = useState(false)
  const [history, move] = useState<string[]>([])
  const a = useAction()
  const query = new URLSearchParams(filters)
  const cursor = history.at(-1)
  if (cursor) query.set('cursor', cursor)
  const { data, error, reload } = useData<{ events: EventRow[]; next_cursor: string | null }>(
    'events?' + query,
    workspace,
    10000,
  )
  function bulk() {
    const { sort, ...selection } = filters
    a.run(async () => {
      const preview = await api<Preview>('events/replay', workspace, 'POST', selection)
      if (!preview.delivery_count) throw Error('No replayable deliveries match these filters.')
      if (
        confirm(
          'Replay ' +
            preview.delivery_count +
            (preview.delivery_count === 1 ? ' delivery across ' : ' deliveries across ') +
            preview.event_count +
            (preview.event_count === 1 ? ' event' : ' events') +
            ' on all matching pages?',
        )
      ) {
        const result = await api<Preview>('events/replay', workspace, 'POST', {
          ...selection,
          confirm: preview.confirmation,
        })
        move([])
        reload()
        alert(result.queued + ' deliveries queued.')
      }
    })
  }
  return (
    <>
      <form
        className="filters"
        onChange={() => setDirty(true)}
        onSubmit={(e) => {
          e.preventDefault()
          const fields = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
          for (const key in fields) if (!fields[key]) delete fields[key]
          if (dead) fields.status = 'dead'
          set(fields)
          setDirty(false)
          move([])
        }}
        onReset={() => {
          set(dead ? { status: 'dead' } : {})
          setDirty(false)
          move([])
        }}
      >
        {!dead && (
          <label>
            Status
            <select name="status">
              <option value="">All statuses</option>
              {[
                'received',
                'queued',
                'delivering',
                'retrying',
                'failed',
                'dead',
                'partially_delivered',
                'delivered',
              ].map((s) => (
                <option key={s} value={s}>
                  {s.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Source
          <select name="source">
            <option value="">All sources</option>
            {sources.data?.sources.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Destination
          <select name="destination">
            <option value="">All destinations</option>
            {destinations.data?.destinations.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          From (UTC)
          <input name="from" type="date" />
        </label>
        <label>
          To (UTC)
          <input name="to" type="date" />
        </label>
        <label>
          Order
          <select name="sort">
            <option value="desc">Newest first</option>
            <option value="asc">Oldest first</option>
          </select>
        </label>
        <button className="primary">Apply filters</button>
        <button type="reset">Reset</button>
      </form>
      {dirty && <p role="status">Apply or reset your filters before exporting or replaying.</p>}
      <Alert error={error || a.error || sources.error || destinations.error} />
      <div className="between">
        <p>Page {history.length + 1} · 25 per page</p>
        <div className="row">
          <a
            className="button"
            aria-disabled={dirty}
            href={dirty ? undefined : '/download?workspace=' + workspace + '&' + new URLSearchParams(filters)}
          >
            <Download />
            Export CSV
          </a>
          {dead && (
            <button disabled={dirty || a.busy || !data?.events.length} className="primary" onClick={bulk}>
              <RotateCcw />
              Bulk replay
            </button>
          )}
        </div>
      </div>
      {!data ? (
        !error && <Loading />
      ) : !data.events.length ? (
        <Empty>
          {dead ? 'No dead letters match.' : 'No matching events.'}
          <a href={dead ? '/events' : '/sources'}>{dead ? 'Browse events' : 'View sources'}</a>
        </Empty>
      ) : (
        <section className="scroll">
          <table>
            <thead>
              <tr>
                <th>Event</th>
                <th>Source</th>
                <th>Status</th>
                <th>Received</th>
                <th>Size</th>
              </tr>
            </thead>
            <tbody>
              {data.events.map((e) => (
                <tr key={e.id} className="clickable" onClick={() => location.assign('/events/' + e.id)}>
                  <td>
                    <a href={'/events/' + e.id}>{e.sender_event_id || e.id.slice(0, 12)}</a>
                  </td>
                  <td>{sources.data?.sources.find((x) => x.id === e.source_id)?.name ?? e.source_id}</td>
                  <td>
                    <Badge value={e.status} />
                    {dead && e.status !== 'dead' && <Badge value="dead" />}
                    {e.payload_deleted_at && ' Expired'}
                  </td>
                  <td>{date(e.received_at)}</td>
                  <td>{e.payload_size_bytes} B</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <div className="row">
        <button disabled={!cursor} onClick={() => move(history.slice(0, -1))}>
          Previous
        </button>
        <button
          disabled={!data?.next_cursor}
          onClick={() => data?.next_cursor && move([...history, data.next_cursor])}
        >
          Next
        </button>
      </div>
    </>
  )
}
function payload(value: string | null) {
  if (value === null) return 'Payload expired'
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(atob(value), (c) => c.charCodeAt(0)),
    )
  } catch {
    return 'Binary payload (base64)\n' + value
  }
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text || 'Empty body'
  }
}
export function Detail({ workspace, id }: { workspace: string; id: string }) {
  const path = 'events/' + encodeURIComponent(id)
  const { data, error, reload } = useData<History>(path, workspace, 4000)
  const dest = useData<{ destinations: Named[] }>('destinations', workspace)
  const name = (id: string) => dest.data?.destinations.find((d) => d.id === id)?.name ?? id
  const [target, select] = useState('')
  const [raw, toggle] = useState(false)
  const a = useAction()
  if (!data) return <Loading error={error} />
  const { event, deliveries, attempts } = data
  const latest = new Map(deliveries.map((d) => [d.destination_id, d]))
  const eligible = [...latest.values()].filter((d) => ['dead', 'delivered'].includes(d.status))
  const replay = () =>
    confirm(
      target ? 'Replay this delivery?' : 'Replay all completed destinations, including successful ones?',
    ) &&
    a.run(async () => {
      await api(path + '/replay', workspace, 'POST', target ? { destination: target } : {})
      reload()
    }, 'Replay queued.')
  return (
    <>
      <a href="/events">← All events</a>
      <section>
        <div className="between">
          <code>{id}</code>
          <Badge value={event.status} />
        </div>
        <p>
          {date(event.received_at)} · {event.payload_size_bytes} bytes
        </p>
        <div className="row">
          <select aria-label="Replay destination" value={target} onChange={(e) => select(e.target.value)}>
            <option value="">All completed destinations</option>
            {eligible.map((d) => (
              <option key={d.id} value={d.destination_id}>
                {name(d.destination_id)} · {d.status}
              </option>
            ))}
          </select>
          <button
            disabled={a.busy || event.body_base64 === null || !eligible.length}
            className="primary"
            onClick={replay}
          >
            <RotateCcw />
            Replay
          </button>
        </div>
        <Alert error={a.error || error} notice={a.notice} />
      </section>
      <section>
        <h2>Delivery timeline</h2>
        {!attempts.length && (
          <Empty>
            No attempts yet.<a href="/destinations">View destinations</a>
          </Empty>
        )}
        {attempts.map((t) => (
          <div key={t.id} className="item between">
            <b>
              {name(t.destination_id)} · Attempt {t.attempt_no}
            </b>
            <span>{date(t.attempted_at)}</span>
            <span>{t.duration_ms} ms</span>
            <code>
              {t.status_code || 'No response'} {t.error}
            </code>
          </div>
        ))}
      </section>
      <section>
        <div className="between">
          <h2>Payload</h2>
          <button onClick={() => toggle(!raw)}>{raw ? 'Formatted' : 'Base64'}</button>
        </div>
        <pre>{raw ? event.body_base64 : payload(event.body_base64)}</pre>
        <h2>Headers</h2>
        <pre>{JSON.stringify(event.headers, null, 2)}</pre>
      </section>
    </>
  )
}
