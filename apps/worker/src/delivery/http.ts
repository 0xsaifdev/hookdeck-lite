import { createHmac } from 'node:crypto'
import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { resolveDestination } from '../../../api/src/modules/destinations/url.ts'
import { destinationSecret } from '../../../api/src/modules/destinations/signing.ts'

export interface Message {
  event_id: string
  destination_id: string
  attempt: number
  signing_nonce: string
  body: Buffer
  headers: Record<string, string | string[]> | null
  content_type: string | null
  url: string
  timeout_ms: number
}

export interface Outcome {
  status: number | null
  error: string | null
  retryAfter?: string
}

export type Send = (message: Message) => Promise<Outcome>

export function signedHeaders(message: Message, key: Buffer) {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const secret = destinationSecret(key, message.destination_id, message.signing_nonce)
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${message.event_id}.${message.attempt}.`).update(message.body).digest('hex')
  const headers: Record<string, string> = {
    'content-type': message.content_type ?? 'application/octet-stream',
    'content-length': String(message.body.length),
    'x-hookdeck-event-id': message.event_id,
    'x-hookdeck-attempt': String(message.attempt),
    'x-hookdeck-timestamp': timestamp,
    'x-hookdeck-signature': 'sha256=' + signature,
  }
  for (const name of ['content-encoding', 'content-language', 'x-event-type', 'x-github-event']) {
    const value = message.headers?.[name]
    if (typeof value === 'string') headers[name] = value
  }
  return headers
}

// Connect to the checked IP directly. The original host remains in Host and TLS SNI.
export function post(target: { url: URL, address: string }, message: Message, key: Buffer, signal: AbortSignal) {
  const { url, address } = target
  const request = url.protocol === 'https:' ? https : http
  return new Promise<Outcome>((resolve, reject) => {
    const req = request(url, {
      method: 'POST', agent: false, signal, family: address.includes(':') ? 6 : 4,
      lookup: (_hostname, _options, cb) => cb(null, address, address.includes(':') ? 6 : 4),
      headers: signedHeaders(message, key),
    }, res => {
      const status = res.statusCode!
      // Do not follow redirects or buffer receiver-controlled response bodies.
      res.destroy()
      resolve({ status, error: status >= 200 && status < 300 ? null : 'HTTP ' + status,
        retryAfter: status === 429 ? res.headers['retry-after'] : undefined })
    })
    req.on('error', reject)
    req.end(message.body)
  })
}

export function sender(key: Buffer, allowHttp: boolean): Send {
  return async message => {
    const signal = AbortSignal.timeout(message.timeout_ms)
    try {
      const target = await resolveDestination(message.url, allowHttp)
      signal.throwIfAborted()
      if (!target) return { status: null, error: 'Destination blocked or unresolved' }
      return await post(target, message, key, signal)
    } catch {
      return { status: null, error: signal.aborted ? 'Request timed out' : 'Connection failed' }
    }
  }
}
