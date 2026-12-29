import { Activity, CheckCircle, TriangleAlert, Inbox } from 'lucide-react'
import { useData } from '../lib/api'
import { Loading, Empty } from './ui'

type Stats = { attempts: number; success_rate: number | null }
type Summary = Stats & {
  events_received: number
  failed_attempts: number
  dead_letters: number
  hourly: { hour: string; events: number }[]
  destinations: (Stats & { name: string; destination_id: string; p95_ms: number | null })[]
  common_errors: { error: string; count: number }[]
}
const rate = (n: number | null) => (n === null ? '—' : (100 * n).toFixed(1) + '%')
export function Overview({ workspace }: { workspace: string }) {
  const { data, error } = useData<{ summary: Summary }>('analytics/summary', workspace, 15000)
  if (!data) return <Loading error={error} />
  const s = data.summary
  const metrics = [
    ['Events · 24h', s.events_received, Activity, 'events'],
    ['Success rate', rate(s.success_rate), CheckCircle, 'destinations'],
    ['Failed attempts', s.failed_attempts, TriangleAlert, 'events'],
    ['Dead letters', s.dead_letters, Inbox, 'dead-letters'],
  ] as const
  const hour = 3600000
  const bars = Array.from({ length: 25 }, (_, i) => {
    const t = (Math.floor(Date.now() / hour) - 24 + i) * hour
    return { t, n: s.hourly.find((h) => Date.parse(h.hour) === t)?.events ?? 0 }
  })
  const max = Math.max(1, ...bars.map((b) => b.n))
  return (
    <>
      <div className="metrics">
        {metrics.map(([title, value, Icon, url]) => (
          <a href={'/' + url} key={title}>
            <Icon />
            <span>{title}</span>
            <strong>{value.toLocaleString()}</strong>
          </a>
        ))}
      </div>
      <section>
        <div className="between">
          <h2>Event volume</h2>
          <small>Last 24 hours · local time</small>
        </div>
        {s.events_received ? (
          <>
            <div className="bars">
              {bars.map(({ t, n }) => (
                <div
                  key={t}
                  title={new Date(t).toLocaleString() + ' · ' + n + ' events'}
                  style={{ height: (n / max) * 100 + '%' }}
                >
                  <small>{n || ''}</small>
                </div>
              ))}
            </div>
            <div className="between">
              {bars
                .filter((_, i) => i % 6 === 0)
                .map((b) => (
                  <small key={b.t}>{new Date(b.t).getHours()}:00</small>
                ))}
            </div>
          </>
        ) : (
          <Empty>
            No events in the past day. Connect a sender to start tracking webhooks.
            <a className="primary" href="/sources">
              Manage sources
            </a>
          </Empty>
        )}
      </section>
      <section>
        <h2>Destination performance · 24h</h2>
        {s.destinations.length ? (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Destination</th>
                  <th>Attempts</th>
                  <th>Success</th>
                  <th>p95 latency</th>
                </tr>
              </thead>
              <tbody>
                {s.destinations.map((d) => (
                  <tr key={d.destination_id}>
                    <td>{d.name}</td>
                    <td>{d.attempts}</td>
                    <td>{rate(d.success_rate)}</td>
                    <td>{d.p95_ms === null ? '—' : Math.round(d.p95_ms) + ' ms'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>
            No receivers connected.<a href="/destinations">Manage destinations</a>
          </Empty>
        )}
      </section>
      {!!s.common_errors.length && (
        <section>
          <h2>Common errors · 24h</h2>
          {s.common_errors.map((e) => (
            <p key={e.error}>
              {e.error} × {e.count}
            </p>
          ))}
        </section>
      )}
    </>
  )
}
