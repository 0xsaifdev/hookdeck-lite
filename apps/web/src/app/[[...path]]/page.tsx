'use client'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import {
  LayoutDashboard,
  Radio,
  Send,
  ListFilter,
  Inbox,
  Settings2,
  LogOut,
  Plus,
  RefreshCw,
} from 'lucide-react'
import { api, useAction, useData, type Workspace, type Named } from '../../lib/api'
import { Alert, Brand, Loading, Name } from '../../components/ui'
import { Overview } from '../../components/overview'
import { Events, Detail } from '../../components/events'
import { Endpoints } from '../../components/endpoints'
import { Settings } from '../../components/settings'

const pages = [
  ['overview', 'Overview', LayoutDashboard],
  ['sources', 'Sources', Radio],
  ['destinations', 'Destinations', Send],
  ['events', 'Events', ListFilter],
  ['dead-letters', 'Dead letters', Inbox],
  ['settings', 'Settings', Settings2],
] as const

function Auth({ signup }: { signup: boolean }) {
  const action = useAction()
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  return (
    <main className="center">
      <form
        className="card"
        method="post"
        onSubmit={(e) => {
          e.preventDefault()
          const body = Object.fromEntries(new FormData(e.currentTarget))
          action.run(async () => {
            if (signup) await api('auth/signup', '', 'POST', body)
            await api('auth/login', '', 'POST', body)
            location.assign('/overview')
          })
        }}
      >
        <Brand />
        <h1>{signup ? 'Create your account' : 'Welcome back'}</h1>
        {signup && <Name />}
        <label>
          Email
          <input type="email" name="email" autoComplete="email" maxLength={254} required />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={signup ? 'new-password' : 'current-password'}
            required
            minLength={signup ? 15 : 1}
            maxLength={256}
          />
          {signup && <small>Use at least 15 characters.</small>}
        </label>
        <Alert {...action} />
        <button disabled={!ready || action.busy} className="primary">
          {signup ? 'Create account' : 'Sign in'}
        </button>
        <a href={signup ? '/login' : '/signup'}>{signup ? 'Sign in instead' : 'Create an account'}</a>
      </form>
    </main>
  )
}

function choose(id: string) {
  localStorage.setItem('workspace', id)
  location.assign('/overview')
}

function Console({ path, id }: { path: string; id?: string }) {
  const user = useData<{ user: Named & { email: string } }>('auth/me')
  const spaces = useData<{ workspaces: Workspace[] }>('workspaces')
  const invites = useData<{ invitations: Named[] }>('workspaces/invitations')
  const [create, show] = useState(false)
  const action = useAction()
  if (!user.data || !spaces.data) return <Loading error={user.error || spaces.error} />
  const { workspaces } = spaces.data
  const w = workspaces.find((x) => x.id === localStorage.getItem('workspace')) ?? workspaces[0]
  const page = pages.find((p) => p[0] === path)
  const logout = (
    <button
      onClick={() =>
        action.run(async () => {
          await api('auth/logout', '', 'POST')
          location.replace('/login')
        })
      }
    >
      <LogOut />
      Sign out
    </button>
  )
  const invitations = invites.data?.invitations.map((x) => (
    <button
      key={x.id}
      onClick={() =>
        action.run(async () => {
          const { workspace } = await api<{ workspace: Workspace }>(
            'workspaces/invitations/' + x.id + '/accept',
            '',
            'POST',
          )
          choose(workspace.id)
        })
      }
    >
      Join {x.name}
    </button>
  ))
  if (!w || create)
    return (
      <main className="center">
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault()
            const body = Object.fromEntries(new FormData(e.currentTarget))
            action.run(async () =>
              choose((await api<{ workspace: Workspace }>('workspaces', '', 'POST', body)).workspace.id),
            )
          }}
        >
          <Brand />
          <h1>Create a workspace</h1>
          <Name />
          <Alert error={action.error || invites.error} />
          <button className="primary" disabled={action.busy}>
            Create workspace
          </button>
          {w && (
            <button type="button" onClick={() => show(false)}>
              Cancel
            </button>
          )}
          <small>Your user ID for invitations</small>
          <code>{user.data.user.id}</code>
        </form>
        <div className="row">
          {invitations}
          {logout}
        </div>
      </main>
    )
  return (
    <div className="shell">
      <aside>
        <Brand />
        <div className="row">
          <select aria-label="Workspace" value={w.id} onChange={(e) => choose(e.target.value)}>
            {workspaces.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
          <button aria-label="New workspace" onClick={() => show(true)}>
            <Plus />
          </button>
        </div>
        <nav>
          {pages.map(([key, label, Icon]) => (
            <a key={key} href={'/' + key} aria-current={path === key ? 'page' : undefined}>
              <Icon />
              {label}
            </a>
          ))}
        </nav>
        <footer>
          <b>{user.data.user.name}</b>
          <small>{user.data.user.email}</small>
          {logout}
        </footer>
      </aside>
      <main>
        <header>
          <div>
            <small>
              {w.name} / {w.role}
            </small>
            <h1>{id ? 'Event detail' : (page?.[1] ?? 'Page not found')}</h1>
          </div>
          <button onClick={() => location.reload()}>
            <RefreshCw />
            Refresh
          </button>
        </header>
        <Alert {...action} />
        {invitations}
        {path === 'overview' && <Overview workspace={w.id} />}
        {(path === 'sources' || path === 'destinations') && (
          <Endpoints workspace={w} sources={path === 'sources'} />
        )}
        {path === 'events' && id ? (
          <Detail workspace={w.id} id={id} />
        ) : (
          (path === 'events' || path === 'dead-letters') && (
            <Events workspace={w.id} dead={path === 'dead-letters'} />
          )
        )}
        {path === 'settings' && <Settings workspace={w} user={user.data.user} />}
        {!page && <a href="/overview">Return to overview</a>}
      </main>
    </div>
  )
}
export default function Page() {
  const [, path, id] = usePathname().split('/')
  if (path === 'login' || path === 'signup') return <Auth signup={path === 'signup'} />
  return <Console path={path || 'overview'} id={id} />
}
