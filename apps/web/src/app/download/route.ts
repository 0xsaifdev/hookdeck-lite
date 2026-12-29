import type { NextRequest } from 'next/server'

export async function GET(req: NextRequest) {
  const params = new URLSearchParams(req.nextUrl.search)
  const workspace = params.get('workspace') ?? ''
  params.delete('workspace')
  return fetch((process.env.API_ORIGIN || 'http://127.0.0.1:3000') + '/v1/events/export?' + params, {
    headers: {
      cookie: req.headers.get('cookie') ?? '',
      'X-Workspace-Id': workspace,
      'Accept-Encoding': 'identity',
    },
    cache: 'no-store',
    signal: req.signal,
  })
}
