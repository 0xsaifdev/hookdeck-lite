import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { retryDelay } from '../../../worker/src/delivery/retry.ts'
import { post, sender } from '../../../worker/src/delivery/http.ts'

test('retry schedule uses jitter, bounded Retry-After and the last interval for extra attempts', () => {
  for (const [index, seconds] of [30, 120, 600, 1800, 7200, 21600, 43200, 43200].entries()) {
    const delay = retryDelay(index + 1)
    expect(delay).toBeGreaterThanOrEqual(seconds * 800)
    expect(delay).toBeLessThanOrEqual(seconds * 1200)
  }
  expect(retryDelay(1, '90')).toBe(90000)
  expect(retryDelay(1, new Date(120000).toUTCString(), 0)).toBe(120000)
  expect(retryDelay(1, '9000000')).toBe(86400000)
  expect(retryDelay(1, 'invalid')).toBeLessThanOrEqual(36000)
})

test('HTTP transport pins the address, refuses redirects and aborts a hanging receiver', async () => {
  let count = 0
  const server = createServer((req, res) => {
    count++
    if (req.url === '/redirect') res.writeHead(302, { location: '/private' }).end()
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No receiver port')
    const url = new URL('http://receiver.invalid:' + addr.port + '/redirect')
    const key = randomBytes(32)
    const message = {
      url: url.href, destination_id: randomUUID(), signing_nonce: randomUUID(), event_id: randomUUID(),
      attempt: 1, timeout_ms: 1000, headers: null, content_type: null, body: Buffer.alloc(0),
    }
    const target = { url, address: '127.0.0.1' }
    expect((await post(target, message, key, AbortSignal.timeout(1000))).status).toBe(302)
    expect(count).toBe(1)
    url.pathname = '/slow'
    await expect(post(target, message, key, AbortSignal.timeout(100))).rejects.toMatchObject({ name: 'AbortError' })
    const blocked = await sender(key, true)({ ...message, url: 'http://127.0.0.1:' + addr.port })
    expect(blocked.status).toBeNull()
    expect(count).toBe(2)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
