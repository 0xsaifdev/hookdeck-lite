import { randomUUID, createHmac } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
export async function verify() {
  const base = 'http://127.0.0.1:33201'
  const html = await (await fetch(base + '/signup')).text()
  assert(html.includes('Create your account'))
  const js = html.match(/src="(\/_next\/static\/[^"]+.js[^"]*)"/)
  assert(js)
  assert((await fetch(base + js[1])).ok)
  console.log('Dashboard page and JavaScript ready')
  const headers = { 'X-CSRF-Protection': '1' }
  async function request(path, data, method = data ? 'POST' : 'GET') {
    const r = await fetch(base + '/v1/' + path, {
      method,
      headers: { ...headers, ...(data && { 'content-type': 'application/json' }) },
      body: JSON.stringify(data),
    })
    if (!r.ok) throw Error(path + ' returned ' + r.status)
    if (path === 'auth/login') headers.cookie = r.headers.get('set-cookie').split(';')[0]
    return r.json()
  }
  const user = { email: randomUUID() + '@example.test', password: randomUUID() }
  await request('auth/signup', user)
  await request('auth/login', user)
  const { workspace } = await request('workspaces', { name: 'Compose verification' })
  headers['X-Workspace-Id'] = workspace.id
  const { source, signing_secret } = await request('sources', { name: 'Sender' })
  assert.equal(source.ingest_url, 'http://127.0.0.1:33200/i/' + source.id)
  // Deleting a paused target exercises the worker without delivering to an external URL.
  const { destination } = await request('destinations', {
    name: 'Paused test receiver',
    url: 'https://8.8.8.8/test',
    paused: true,
  })
  await request('sources/' + source.id + '/destinations', { destination_id: destination.id })
  const body = '{"test":true}'
  const res = await fetch(source.ingest_url, {
    method: 'POST',
    body,
    headers: {
      'Content-Type': 'application/json',
      'X-Hookdeck-Signature': createHmac('sha256', signing_secret).update(body).digest('hex'),
    },
  })
  assert.equal(res.status, 202)
  const { event_id } = await res.json()
  const event = () => request('events/' + event_id)
  assert.equal((await event()).event.status, 'queued')
  console.log('Auth, API proxy, routing, signed ingestion and queue ready')
  await request('destinations/' + destination.id, undefined, 'DELETE')
  let processed = false
  for (let i = 0; i < 50; i++) {
    const row = await event()
    if (row.event.status === 'dead') {
      processed = true
      assert.equal(row.attempts.length, 0)
      console.log('Worker processed deleted, paused receiver without outbound requests')
      break
    }
    await sleep(200)
  }
  assert(processed, 'Worker failed to process the queued event within 10 seconds')
  const csv = await fetch(base + '/download?workspace=' + workspace.id, { headers })
  assert.equal(csv.status, 200)
  assert((await csv.text()).includes(event_id))
  console.log('CSV download verified')
}
