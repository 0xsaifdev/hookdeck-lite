# Event history, replay and analytics

Run `pnpm db:migrate` through 014 and start the API. Review [worker retention](worker.md#scheduled-maintenance) before starting the worker. Use a test workspace and a receiver you control. Replays send real requests and can repeat downstream actions.

Use the [login cookie jar](api.md) and set `id` to the workspace UUID. Owners and members can read and replay. An existing workspace API key also works with `-H "Authorization: Bearer $token"` in place of `-b "$jar"`. Keep the workspace header and CSRF header for writes.

```bash
base=http://127.0.0.1:3000/v1  # Use port 3001 with Docker Compose
scope=(-b "$jar" -H "X-Workspace-Id: $id")
write=("${scope[@]}" -H 'X-CSRF-Protection: 1' -H 'Content-Type: application/json')
curl -fsS "${scope[@]}" "$base/events?limit=25&sort=desc" | jq
curl -fsS "${scope[@]}" "$base/events/dead-letter" | jq
curl -fsS "${scope[@]}" "$base/events/export?status=failed" -o failed.csv
curl -fsS "${scope[@]}" "$base/analytics/summary" | jq
```

GET /v1/events returns events and next_cursor. Pass the cursor as `cursor` with the same filters until next_cursor is null. The default page size is 25 and the allowed range is 1–100. Sort by receipt time with desc (default) or asc. Export streams matching metadata in batches of 500 without pagination parameters, bodies or headers. Concurrent changes can affect later batches.

- Filter by source or destination UUID and inclusive from and to dates (UTC YYYY-MM-DD) or ISO timestamps with time zone.
- Status accepts received, queued, delivering, retrying, delivered, partially_delivered, dead or failed. Dead finds events with a current dead delivery, including partial failures. Failed also includes retrying deliveries. With a destination, delivery states apply to that receiver. The returned status always describes the whole event.
- The dead-letter endpoint forces dead status. Invalid filters and malformed cursors return 400.

## Inspect and replay

Set event and dest to an event UUID and a destination UUID from its delivery history.

```bash
curl -fsS "${scope[@]}" "$base/events/$event" | jq
curl -fsS "${write[@]}" -d "$(jq -nc --arg destination "$dest" '{destination}')" "$base/events/$event/replay" | jq
```

Detail returns event metadata, headers, the original bytes as event.body_base64, deliveries and chronological attempts. A single replay with an empty JSON object targets all completed historical destinations, **including successes**. Deleted receivers are excluded. A replay uses the current receiver URL and retry policy. Normal pauses, rate limits and circuit controls still apply. A 202 means queued. Check detail again for the outcome. Each new delivery references its predecessor via replay_of_id. Only the latest delivery per destination determines the current result.

Missing events return 404, expired payloads return 410 and an event without eligible targets returns 409.

## Bulk replay

Preview first. Adjust the dates to match the events you want to resend.

```bash
filters=$(jq -nc --arg destination "$dest" '{destination,status:"failed",from:"2026-12-01",to:"2026-12-07"}')
preview=$(curl -fsS "${write[@]}" -d "$filters" "$base/events/replay")
echo "$preview" | jq
```

Review event_count and delivery_count before confirming. Filters are optional. The default failed and dead both select terminal failures only. Automatic retries already have work scheduled. Use delivered explicitly to repeat successful deliveries. Expired payloads are excluded. Omitting destination selects all matching receivers.

```bash
body=$(jq -c --arg confirm "$(jq -r .confirmation <<<"$preview")" '. + {confirm}' <<<"$filters")
curl -fsS "${write[@]}" -d "$body" "$base/events/replay" | jq
```

A changed selection returns 409 PREVIEW_CHANGED. Preview again and review the new counts. A successful confirmation returns 202 with queued equal to the number of new delivery jobs.

## Analytics

GET /v1/analytics/summary returns a summary with events_received, hourly receipt counts for nonempty hours, attempts, failed_attempts, success_rate, ten common_errors and per-destination attempts, success_rate and p95_ms over the last 24 hours. Rates are fractions of attempts with HTTP 2xx responses. Rates and latency are null without samples. The dead_letters count covers current dead deliveries across retained history.
