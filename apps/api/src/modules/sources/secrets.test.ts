import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { issueSecret, verifySourceSignature } from './secrets.ts'

test('source signatures bind to raw bytes, source identity and an unexpired secret', () => {
  const key = randomBytes(32)
  const identity = { workspace_id: randomUUID(), id: randomUUID() }
  const current = issueSecret(key, identity)
  const previous = issueSecret(key, identity)
  const source = {
    ...identity, enabled: true, deleted_at: null, secret_encrypted: current.encrypted,
    previous_secret_encrypted: previous.encrypted, previous_secret_expires_at: new Date(Date.now() + 60000),
  }
  const body = Buffer.from([255, 0, 9])
  const sign = (secret: string) => createHmac('sha256', secret).update(body).digest()
  const signature = sign(current.signing_secret)
  expect(verifySourceSignature(key, source, body, signature)).toBe(true)
  expect(verifySourceSignature(key, source, body, sign(previous.signing_secret))).toBe(true)
  source.previous_secret_expires_at = new Date(0)
  expect(verifySourceSignature(key, source, body, sign(previous.signing_secret))).toBe(false)
  expect(verifySourceSignature(key, source, Buffer.from('other'), signature)).toBe(false)
  expect(verifySourceSignature(key, source, body, Buffer.alloc(1))).toBe(false)
  expect(verifySourceSignature(key, { ...source, enabled: false }, body, signature)).toBe(false)
  expect(verifySourceSignature(key, { ...source, deleted_at: new Date() }, body, signature)).toBe(false)
  expect(() => verifySourceSignature(key, { ...source, id: randomUUID() }, body, signature)).toThrow()
})
