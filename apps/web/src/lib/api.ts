import { useEffect, useState } from 'react'

export type Named = { id: string; name: string }
export type Workspace = Named & {
  role: 'owner' | 'member'
  retention_days: number
  metadata_retention_days: number
}
export type Source = Named & { enabled: boolean; ingest_url: string }
export type Destination = Named & {
  url: string
  max_attempts: number
  timeout_ms: number
  rate_limit_per_second: number
  paused: boolean
  consecutive_failures: number
  circuit_state: string
}

export async function api<T = unknown>(
  path: string,
  workspace = '',
  method = 'GET',
  data?: object,
): Promise<T> {
  const response = await fetch('/v1/' + path, {
    method,
    cache: 'no-store',
    headers: {
      ...(workspace && { 'X-Workspace-Id': workspace }),
      ...(method !== 'GET' && { 'X-CSRF-Protection': '1' }),
      ...(data && { 'Content-Type': 'application/json' }),
    },
    body: JSON.stringify(data),
  })
  if (response.status === 401 && path !== 'auth/login') location.replace('/login')
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) throw Error(result?.message || 'Cannot reach the API. Please retry.')
  return result
}

export function useData<T>(path: string, workspace = '', interval = 0) {
  const [data, set] = useState<{ key: string; value: T }>()
  const [error, fail] = useState('')
  const [version, bump] = useState(0)
  const key = workspace + '/' + path
  useEffect(() => {
    if (!path) return
    let active = true
    let timer: number
    async function load() {
      try {
        const value = await api<T>(path, workspace)
        if (active) {
          set({ key, value })
          fail('')
        }
      } catch (e) {
        if (active) fail((e as Error).message)
      }
      if (active && interval) timer = window.setTimeout(load, interval)
    }
    fail('')
    load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [path, workspace, key, version, interval])
  return { data: data?.key === key ? data.value : undefined, error, reload: () => bump((n) => n + 1) }
}

export function useAction() {
  const [busy, set] = useState(false)
  const [error, fail] = useState('')
  const [notice, tell] = useState('')
  async function run(fn: () => Promise<void>, message = '') {
    if (busy) return
    set(true)
    fail('')
    tell('')
    try {
      await fn()
      tell(message)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      set(false)
    }
  }
  return { run, busy, error, notice }
}
