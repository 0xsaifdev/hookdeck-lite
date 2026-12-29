# Destinations and routing

A destination stores a receiver URL and delivery settings. One source can link to multiple destinations and several sources can share one destination within a workspace. Apply migrations through 013 before creating destinations.

## API reference

Send `X-Workspace-Id` on every request and `X-CSRF-Protection: 1` on writes, including bearer requests. Use a session cookie unless the route also supports a workspace API key. As with [sources](sources.md), a Bearer header takes precedence over the cookie. Owners can [manage API keys](workspaces.md#api-keys) in Settings.

| Method and path | Permission | Success |
| --- | --- | --- |
| GET /v1/destinations | Member, owner or key | 200 destinations array, newest first |
| POST /v1/destinations | Owner or key | 201 destination and one-time signing_secret |
| POST /v1/destinations/:id/rotate-secret | Owner | 200 new signing_secret, effective immediately |
| GET /v1/destinations/:id | Member or owner | 200 destination |
| PATCH /v1/destinations/:id | Owner or key | 200 updated destination |
| DELETE /v1/destinations/:id | Owner | 200 success |
| GET /v1/destinations/:id/health | Member or owner | 200 health |
| GET /v1/sources/:id/destinations | Member or owner | 200 linked destinations |
| POST /v1/sources/:id/destinations | Owner | 201 link. Send destination_id as a UUID |
| DELETE /v1/sources/:id/destinations/:destinationId | Owner | 200 success |

Create requires name and url. PATCH accepts a nonempty subset of the same fields. Unknown fields are rejected.

| JSON field | Accepted value | Default |
| --- | --- | --- |
| name | 1–100 characters after trimming | Required |
| url | Public HTTPS URL up to 2048 characters | Required |
| timeout_ms | Positive 32-bit integer in milliseconds | 10000 |
| max_attempts | Positive 32-bit integer including the initial attempt | 8 |
| rate_limit_per_second | Integer from 1 to 10000 | 50 |
| paused | Boolean | false |

Pausing preserves routing links. Resume by setting paused to false. Deleting a source or destination removes its routing links. Deleted destinations are hidden and paused. Historical deliveries and attempts remain. [Ingestion](ingestion.md) queues PostgreSQL delivery rows even while paused. The [delivery worker](worker.md) checks pause state before claiming work. Requests already in flight may finish.

### URL checks

The API validates URLs on creation and URL changes. It rejects embedded credentials, fragments, internal and special-use addresses, and names with any disallowed DNS answer. DNS errors, empty results and timeouts also fail validation. HTTP is allowed only in development. Use a public test receiver even in development. The API stores and returns the URL, so avoid secrets in paths and query parameters.

The worker resolves and checks addresses again at send time, pins the connection to a checked IP and refuses redirects. Saving a destination makes no HTTP request.

### Health

The [safety guide](safety.md) explains automatic cooldowns, recovery probes and the rate limit. The last 24 hours are measured by attempt time, counting each retry separately. A 2xx response is successful. The rate is a fraction from 0 to 1. The latest failure includes status_code, error and attempted_at. With no attempts the response is:

```json
{"health":{"paused":false,"rate_limit_per_second":50,"circuit_state":"closed","consecutive_failures":0,"circuit_open_until":null,"probe_in_flight":false,"attempts":0,"successful":0,"success_rate":null,"last_error":null}}
```

## Local walkthrough

Follow [local setup](../README.md#local-development) and [authentication steps 1–4](api.md#try-authentication-locally). Keep the same Bash terminal, cookie jar and headers. This example uses jq, creates a disposable workspace and discards its source signing secret. The example address is for configuration testing only. This walkthrough discards the signing secret. Do not send real events to this workspace.

```bash
wid=$(curl -fsS -b "$jar" "${headers[@]}" -d '{"name":"Routing demo"}' "$base/v1/workspaces" | jq -er '.workspace.id')
scope=(-b "$jar" -H "X-Workspace-Id: $wid" -H 'X-CSRF-Protection: 1')
json=(-H 'Content-Type: application/json')
sid=$(curl -fsS "${scope[@]}" "${json[@]}" -d '{"name":"Orders"}' "$base/v1/sources" | jq -er '.source.id')
dest="$base/v1/destinations"
links="$base/v1/sources/$sid/destinations"
did=$(curl -fsS "${scope[@]}" "${json[@]}" -d '{"name":"Billing","url":"https://example.org/receive"}' "$dest" | jq -er '.destination.id')
curl -fsS "${scope[@]}" "$dest" | jq
curl -fsS "${scope[@]}" "${json[@]}" -d "{\"destination_id\":\"$did\"}" "$links" | jq
curl -fsS "${scope[@]}" -X PATCH "${json[@]}" -d '{"paused":true,"timeout_ms":5000,"max_attempts":3}' "$dest/$did" | jq
curl -fsS "${scope[@]}" "$links" | jq
curl -fsS "${scope[@]}" -X PATCH "${json[@]}" -d '{"paused":false}' "$dest/$did" | jq
curl -fsS "${scope[@]}" "$dest/$did/health" | jq
curl -fsS "${scope[@]}" -X DELETE "$links/$did" | jq
curl -fsS "${scope[@]}" -X DELETE "$dest/$did" | jq
curl -sS -i "${scope[@]}" "$dest/$did"
```

Expect the paused receiver to remain linked, the health response to show zero attempts and the final GET to return 404. Finish with [logout](api.md#5-log-out-and-check-revocation).

## Troubleshooting and tests

- 400 INVALID_DESTINATION_URL means the protocol, address or DNS result failed validation. INVALID_INPUT covers invalid fields or IDs. INVALID_WORKSPACE means the workspace header is missing or malformed.
- 401 indicates invalid credentials or an unsupported API key operation. 403 indicates a missing CSRF header or insufficient role.
- 404 covers inaccessible workspaces, missing or deleted resources and absent links. 409 ALREADY_LINKED means the source already routes to that destination.

Run `pnpm test:unit` for [URL validation](../apps/api/src/modules/destinations/url.test.ts) and `pnpm test:integration` for [routing, authorization and health](../apps/api/tests/integration/destinations.test.ts). See [test setup](testing.md).
