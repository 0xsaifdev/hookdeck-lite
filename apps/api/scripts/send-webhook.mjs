// Read bytes from stdin so the signature covers exactly what fetch sends.
import { createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

const [url, eventId = randomUUID()] = process.argv.slice(2)
const secret = process.env.SIGNING_SECRET
if (!secret || !url) throw new Error('Provide SIGNING_SECRET and the source ingest URL.')
const body = readFileSync(0)
const timestamp = String(Math.floor(Date.now() / 1000))
const signature = createHmac('sha256', 'v1:' + secret)
  .update(timestamp + '\n' + eventId + '\n')
  .update(body).digest('hex')
const response = await fetch(url, {
  method: 'POST', redirect: 'error', body,
  headers: {
    'Content-Type': process.env.CONTENT_TYPE ?? 'application/json',
    'X-Hookdeck-Signature': 'sha256=' + signature,
    'X-Hookdeck-Timestamp': timestamp,
    'X-Hookdeck-Event-Id': eventId,
  },
})
console.log(response.status, await response.text())
if (response.status !== 202) process.exitCode = 1
