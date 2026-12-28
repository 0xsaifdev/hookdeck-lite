import { hkdfSync } from 'node:crypto'

// A fresh nonce rotates one destination without changing any other signing key.
export function destinationSecret(master: Buffer, id: string, nonce: string) {
  const bytes = hkdfSync('sha256', master, nonce, 'hookdeck-lite/outbound/v1/' + id, 32)
  return 'whout_' + Buffer.from(bytes).toString('base64url')
}
