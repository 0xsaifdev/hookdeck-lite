# Delivery worker and retries

## Start the processes

From the repo root, follow [local setup](../README.md#local-development). Existing checkouts need `pnpm install`, `pnpm services:up` and `pnpm db:migrate` through migration 014. Keep the existing SOURCE_ENCRYPTION_KEY. Both processes read apps/api/.env and must use the same DATABASE_URL, REDIS_URL, NODE_ENV and encryption key.

**Starting a worker can send previously queued payloads to real destinations.** Check destination URLs and pause unwanted receivers before starting it. An unlinked destination can still have previously queued work.

| Terminal | Development | After pnpm build |
| --- | --- | --- |
| API | `pnpm dev` | `pnpm start` |
| Worker | `pnpm worker:dev` | `pnpm worker:start` |

WORKER_CONCURRENCY defaults to 12 and accepts 2–100. The dispatcher ranks work across destinations and budgets half the concurrency per destination. The [safety controls](safety.md) separately enforce the per-destination token bucket and five-minute circuit cooldown. Use a dedicated Redis database per environment. The worker uses the BullMQ queue hookdeck-deliveries.

## Test without contacting an external receiver

With [test services](testing.md) running, execute this command. You do not need to run the worker separately.

```sh
pnpm --filter @hookdeck-lite/api test tests/integration/worker.test.ts
```

The test creates an isolated database schema, a BullMQ queue and a temporary HTTP receiver. The receiver responds 503 three times and then 204. The test advances the database retry deadlines, checks all four signed requests and attempt records, and verifies the final delivered status. It also exercises paused destinations, an expired lease and a blocked destination. Only the test transport connects to loopback. Production and development workers both reject private addresses.

## Test with your own receiver

1. Create a [destination](destinations.md) using your public HTTPS receiver. Save the top-level signing_secret from the creation response securely. To provision an existing destination, an owner can POST to `/v1/destinations/:id/rotate-secret` using the same cookie, workspace and CSRF headers. The new secret takes effect immediately for new claims. Coordinate rotation with the receiver.
2. Link a source and [send a signed webhook](ingestion.md). The source signing secret authenticates inbound requests. The separate destination secret authenticates outbound requests.
3. Check the receiver logs and GET `/v1/destinations/:id/health`. To inspect the attempt timeline in local Compose, use the workspace UUID and event_id returned by ingestion.

```bash
docker compose -f infra/compose.yml exec -T postgres psql -U hookdeck -d hookdeck -v workspace="$wid" -v event="$event_id" <<'SQL'
SELECT d.destination_id, d.status, d.next_attempt_at, a.attempt_no,
       a.attempted_at, a.status_code, a.duration_ms, a.error
FROM deliveries d LEFT JOIN delivery_attempts a
  ON a.workspace_id = d.workspace_id AND a.delivery_id = d.id
WHERE d.workspace_id = :'workspace' AND d.event_id = :'event'
ORDER BY d.destination_id, a.attempt_no;
SQL
```

## Receiver contract

The worker POSTs the original bytes. It forwards Content-Type, Content-Encoding, Content-Language, X-Event-Type and X-GitHub-Event when available as single values. It calculates Content-Length and generates the following headers. Authorization, cookies and inbound signatures are excluded.

| Header | Value |
| --- | --- |
| X-Hookdeck-Event-Id | Stable event UUID across retries |
| X-Hookdeck-Attempt | One-based logical attempt number |
| X-Hookdeck-Timestamp | Unix seconds for the current send |
| X-Hookdeck-Signature | sha256= followed by the hexadecimal HMAC-SHA256 |

Verify the exact bytes before parsing the body. This Node.js example uses the destination secret including its whout_ prefix.

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

function valid(headers, rawBody, secret) {
  const timestamp = headers['x-hookdeck-timestamp']
  const id = headers['x-hookdeck-event-id']
  const attempt = headers['x-hookdeck-attempt']
  const signature = headers['x-hookdeck-signature']
  if (!/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false
  if (!/^sha256=[a-f0-9]{64}$/.test(signature)) return false
  const expected = createHmac('sha256', secret)
    .update(timestamp + '.' + id + '.' + attempt + '.')
    .update(rawBody).digest()
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))
}
```

Delivery is **at least once**. After verification, deduplicate by event ID within the receiver's destination scope. Persist the ID atomically with the business change and acknowledge already processed events with 2xx. An interrupted request can be sent again with the same attempt number.

## Scheduling and failure handling

PostgreSQL holds the payload, schedule, lease and history. Every 200 ms the dispatcher looks for due deliveries and publishes identifiers to BullMQ. Workers claim eligible rows in a short transaction and perform HTTP outside the transaction. They recheck DNS, reject private or mixed DNS answers, connect to a checked address and never follow redirects.

- A 2xx response succeeds. All other statuses, including 4xx, timeouts and network failures retry to the configured limit. The first attempt is immediate. Later waits are 30 seconds, 2 minutes, 10 minutes, 30 minutes, 2 hours, 6 hours and 12 hours with ±20% jitter. Additional attempts reuse the 12-hour interval. A 429 Retry-After in seconds or HTTP date can extend the delay up to 24 hours.
- Each completed attempt and its delivery state are saved together. Exhausted deliveries enter the PostgreSQL dead-letter queue as status dead. A deleted destination or expired payload ends pending delivery without making another request. Paused destinations retain work until resumed.
- Event status reflects all destinations. Active work shows delivering, retrying or queued. Final results are delivered, dead or partially_delivered.
- If Redis is unavailable, ingestion can still persist work. The dispatcher resumes after reconnecting. SIGTERM and SIGINT allow up to 30 seconds for shutdown. If a process stops before saving an outcome, the lease expires after the configured HTTP timeout plus 15 seconds. A new claim can repeat that logical attempt. An old lease cannot overwrite its replacement's result.

## Scheduled maintenance

**Check workspace retention settings and backups before starting the upgraded worker.** Cleanup runs on startup and after UTC midnight. It permanently clears event bodies and headers after retention_days (default 30), then deletes event metadata and associated delivery history after metadata_retention_days (default 90). Both ages start at receipt. Shortening a window applies to existing events. Pausing delivery does not extend retention. Active delivery leases defer metadata removal.

Workers share cleanup in short database batches and retry maintenance failures after a minute. At startup and hourly the worker releases expired circuit probe leases. Health statistics use live attempt history. Recovery requires a real delivery. Maintenance sends no synthetic webhooks and preserves manual pauses.
