# Delivery safety and control

## Upgrade

Stop old workers before upgrading. Run `pnpm db:migrate` through 013_destination_controls and restart the API and worker. Old workers do not enforce the new controls. The migration initializes existing destinations with a closed circuit, zero consecutive failures and 50 tokens per second. It preserves the manual pause flag and existing attempts. Failure streaks start at deployment.

## Inspect a destination

Use the [destination walkthrough](destinations.md#local-walkthrough) through the creation of the destination. Before deleting it, run the following in the same Bash terminal.

```bash
curl -fsS "${scope[@]}" "$dest/$did/health" | jq
curl -fsS "${scope[@]}" -X PATCH "${json[@]}" -d '{"rate_limit_per_second":10}' "$dest/$did" | jq
curl -fsS "${scope[@]}" "$dest" | jq '.destinations[] | {id, paused, rate_limit_per_second, circuit_state, consecutive_failures, circuit_open_until, probe_in_flight}'
```

An owner session or an active workspace API key can set rate_limit_per_second on create or PATCH. Use an integer from 1 to 10000. GET /v1/destinations/:id/health requires a workspace session. The destination list, detail, linked destinations and health responses include the circuit fields. Example health while an automatic pause is active:

```json
{
  "health": {
    "paused": false,
    "rate_limit_per_second": 10,
    "circuit_state": "open",
    "consecutive_failures": 20,
    "circuit_open_until": "2026-12-29T12:05:00.000Z",
    "probe_in_flight": false,
    "attempts": 20,
    "successful": 0,
    "success_rate": 0,
    "last_error": {
      "status_code": 503,
      "error": "HTTP 503",
      "attempted_at": "2026-12-29T12:00:00.000Z"
    }
  }
}
```

## How delivery resumes

| Circuit state | What the worker does |
| --- | --- |
| closed | Sends due work. A 2xx clears the streak. Twenty consecutive failed attempts across the destination open the circuit. |
| open | Holds delivery until circuit_open_until, five minutes after opening. New events still queue. A manual resume cannot override the cooldown. |
| half_open | The cooldown elapsed. The next eligible real delivery is the single recovery probe. A 2xx closes the circuit and resets the streak. A failure starts a new five-minute cooldown. |

The worker never sends a synthetic webhook to test recovery. If nothing is due, half_open waits for work. Retry deadlines still apply. A manual pause stops new sends in every state. Requests already in flight can complete and contribute to the 24-hour statistics. Late results from before opening cannot decide recovery.

PostgreSQL persists the circuit and the probe lease. An interrupted probe can be replaced when the lease expires. The lease lasts for the HTTP timeout plus 15 seconds. A replacement invalidates the previous probe's authority over the circuit. Delivery remains [at least once](worker.md#receiver-contract).

## Rate limits

All workers sharing the same Redis database use one atomic token bucket per workspace and destination. Each attempt, including retries and probes, needs one token. A full bucket holds one second of credit, so the default allows a burst of 50 and refills at 50 per second. This controls the sustained rate and allows short bursts across a one-second window. Worker concurrency and polling can reduce throughput further.

A denied token leaves the job pending with no additional attempt. The dispatcher checks again on subsequent polls. If Redis is unreachable, workers defer new sends. The API can continue accepting signed webhooks into PostgreSQL. Losing Redis data resets token buckets to full. Circuit state remains in PostgreSQL.

## Verify locally

After [test setup](testing.md), run these from the repository root. They do not contact an external receiver.

```sh
pnpm test:unit
pnpm --filter @hookdeck-lite/api test tests/integration/controls.test.ts tests/integration/worker.test.ts tests/integration/destinations.test.ts
```

The [control tests](../apps/api/tests/integration/controls.test.ts) use separate Redis clients, hold sends open to simulate concurrency and advance the cooldown in a temporary PostgreSQL schema. The worker suite checks shutdown with an active send. Unit tests cover private addresses, a DNS answer switching to loopback, pinned HTTP connections, redirects and timeouts.
