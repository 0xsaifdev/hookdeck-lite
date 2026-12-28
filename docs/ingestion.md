# Receiving webhooks

POST to the ingest_url returned by [source creation](sources.md). Both `/i/:sourceId` and `/ingest/:sourceId` accept the same requests. Use the source signing secret. No login cookie, workspace header, API key or CSRF header is required. The source determines the workspace.

## Try it locally

Start with the [setup guide](../README.md#local-development) and complete [authentication steps 1–4](api.md#try-authentication-locally). Keep the same Bash terminal in the repository root. These commands use curl, jq and Node.js. Use a local INGEST_BASE_URL and a disposable workspace. The signing secret is returned once. Keep shell tracing off and avoid printing it.

```bash
wid=$(curl -fsS -b "$jar" "${headers[@]}" -d '{"name":"Ingest demo"}' "$base/v1/workspaces" | jq -er '.workspace.id')
scope=(-b "$jar" "${headers[@]}" -H "X-Workspace-Id: $wid")
created=$(curl -fsS "${scope[@]}" -d '{"name":"Orders"}' "$base/v1/sources")
sid=$(jq -er '.source.id' <<< "$created")
url=$(jq -er '.source.ingest_url' <<< "$created")
secret=$(jq -er '.signing_secret' <<< "$created")
unset created
```

Optionally [link one or more destinations](destinations.md) to this source before sending. A source without destinations still accepts and stores events.

```bash
printf '%s' '{"order":42}' | SIGNING_SECRET="$secret" node apps/api/scripts/send-webhook.mjs "$url" order-42
printf '%s' '{"order":42}' | SIGNING_SECRET="$secret" node apps/api/scripts/send-webhook.mjs "$url" order-42
unset secret
```

Expect two HTTP 202 responses with the same generated event ID. The first has duplicate false and the second has duplicate true. The [sender script](../apps/api/scripts/send-webhook.mjs) reads exact bytes from stdin, signs each request with the current time and defaults to application/json. Set CONTENT_TYPE for other formats. Omitting the final argument generates a new sender ID each run.

To test rejection, send a request without a signature. Expect HTTP 401 and no new event.

```bash
curl -sS -i --data-binary '{"order":43}' "$url"
```

Inspect the rows in the default Compose database, then [log out](api.md#5-log-out-and-check-revocation).

```bash
docker compose -f infra/compose.yml exec -T postgres psql -U hookdeck -d hookdeck -v source="$sid" -v workspace="$wid" <<'SQL'
SELECT e.id, e.sender_event_id, e.status, e.payload_size_bytes, count(d.id) AS jobs
FROM events e LEFT JOIN deliveries d ON d.event_id = e.id AND d.workspace_id = e.workspace_id
WHERE e.workspace_id = :'workspace' AND e.source_id = :'source'
GROUP BY e.id;
SQL
```

## Sender contract

The maximum HTTP body is 1 MiB (1,048,576 bytes). Sign exactly the bytes sent, including whitespace and trailing newlines. The receiver does not parse JSON or decompress the body. Use the full issued secret including its whsec_ prefix as text.

| Header | Format |
| --- | --- |
| X-Hookdeck-Signature | Required HMAC-SHA256 as 64 hex digits, optionally prefixed with sha256= |
| X-Hookdeck-Timestamp | Recommended Unix seconds, at most 300 seconds before or after server time |
| X-Hookdeck-Event-Id | Recommended stable sender ID, 1–255 printable ASCII characters excluding spaces and commas |

**Recommended signed envelope** — when either optional header is present, use the UTF-8 key `v1:` followed by the full signing secret. Sign the timestamp, one LF byte, sender ID, one LF byte and raw body, in that order. An omitted field is an empty string. The separate key prevents reusing this signature for a body-only request.

```js
import { createHmac } from 'node:crypto'

const signature = createHmac('sha256', 'v1:' + signingSecret)
  .update((timestamp ?? '') + '\n' + (senderId ?? '') + '\n')
  .update(rawBody)
  .digest('hex')
```

**Body-only mode** — if both optional headers are absent, compute HMAC-SHA256 over just the raw body using the full signing secret directly. This mode has no freshness or duplicate protection. Use both optional headers for retries. Refresh the timestamp and signature while preserving the original sender ID.

IDs are unique per source while event metadata exists. The first accepted event wins even if a retry supplies a different body. Reusing an ID on another source is allowed. A retry never generates extra jobs or adds newly linked destinations. Without an ID, each accepted request creates a separate event.

## Storage and responses

HTTP 202 confirms the PostgreSQL transaction committed. It makes no claim about downstream delivery. The server stores the payload, byte count, content type, receipt time and lowercased header names. Repeated values are arrays. It omits Authorization, Proxy-Authorization, Cookie, Set-Cookie, X-API-Key, X-Hookdeck-Signature and X-Workspace-Id. Other custom headers and payloads may contain sensitive data.

An event with no active links stays received. Otherwise its status becomes queued and each linked, non-deleted destination gets one durable delivery row with its configured retry limit. Paused destinations remain queued. The HTTP handler does not use Redis. Run the [worker](worker.md) separately to send these jobs and retry failures.

Errors use `{"error":{"code":"INVALID_SIGNATURE","message":"...","requestId":"..."}}`.

| HTTP | Code | Action |
| --- | --- | --- |
| 400 | INVALID_EVENT_ID or INVALID_REQUEST | Check sender ID and request format |
| 401 | INVALID_SIGNATURE or INVALID_TIMESTAMP | Check signing mode, exact bytes, clock and secret rotation |
| 403 | SOURCE_DISABLED | Re-enable the source before resending |
| 404 | SOURCE_NOT_FOUND | Check the source URL and deletion status |
| 413 | PAYLOAD_TOO_LARGE | Reduce the body size |
| 503 | INGEST_UNAVAILABLE | Storage could not be confirmed. Retry using the same sender ID |

Run `pnpm --filter @hookdeck-lite/api test tests/integration/ingest.test.ts` with [test PostgreSQL](testing.md). The test runs with Redis disconnected, exercises concurrent retries and deliberately fails a delivery insert to check rollback. Its schema is temporary.
