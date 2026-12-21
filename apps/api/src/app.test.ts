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
