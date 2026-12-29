import { expect, test } from 'vitest'
import { buildApp } from './app.ts'

test('readiness follows dependency availability while liveness stays up', async () => {
  let available = false
  const app = buildApp(async () => {
    if (!available) throw new Error('offline')
  }, false)

  try {
    expect((await app.inject('/healthz')).statusCode).toBe(200)
    const response = await app.inject('/healthg')
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ status: 'ok' })
    expect((await app.inject('/readyz')).statusCode).toBe(503)
    available = true
    expect((await app.inject('/readyz')).statusCode).toBe(200)
  } finally {
    await app.close()
  }
})

test('only the proxied API uses the nearest forwarded client for rate limiting', async () => {
  for (const proxied of [false, true]) {
    const app = buildApp(async () => {}, false, undefined, proxied)
    app.get('/client', async request => ({ ip: request.ip }))
    try {
      const response = await app.inject({
        url: '/client', remoteAddress: '127.0.0.1',
        headers: { 'x-forwarded-for': '192.0.2.2, 192.0.2.1' },
      })
      expect(response.json().ip).toBe(proxied ? '192.0.2.1' : '127.0.0.1')
    } finally {
      await app.close()
    }
  }
})
