import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Selectable } from 'kysely'
import type { SourcesTable } from '../../db/schema.ts'

type Identity = { workspace_id: string, id: string }
const context = (source: Identity) => Buffer.from(source.workspace_id + ':' + source.id)

// Each stored value is a fresh 12-byte IV, 16-byte authentication tag and ciphertext.
export function issueSecret(key: Buffer, source: Identity) {
  const signing_secret = 'whsec_' + randomBytes(32).toString('base64url')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(context(source))
  const data = Buffer.concat([cipher.update(signing_secret, 'utf8'), cipher.final()])
  return { signing_secret, encrypted: Buffer.concat([iv, cipher.getAuthTag(), data]) }
}

type SigningSource = Pick<Selectable<SourcesTable>, 'id' | 'workspace_id' | 'enabled' | 'deleted_at'
  | 'secret_encrypted' | 'previous_secret_encrypted' | 'previous_secret_expires_at'>

// The ingest handler will supply the raw body and decoded HMAC, before parsing JSON.
export function verifySourceSignature(key: Buffer, source: SigningSource, body: Buffer, signature: Buffer) {
  if (source.deleted_at || !source.enabled || signature.length !== 32) return false
  function matches(data: Buffer) {
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
    decipher.setAAD(context(source))
    decipher.setAuthTag(data.subarray(12, 28))
    const secret = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()])
    return timingSafeEqual(createHmac('sha256', secret).update(body).digest(), signature)
  }
  if (matches(source.secret_encrypted)) return true
  return !!source.previous_secret_encrypted && !!source.previous_secret_expires_at
    && source.previous_secret_expires_at.getTime() > Date.now() && matches(source.previous_secret_encrypted)
}
