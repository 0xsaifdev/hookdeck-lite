# Webhook sources

A source identifies an incoming webhook stream in one workspace. Its URL stays the same when you rename it, disable it or rotate the signing secret. Use the [ingestion guide](ingestion.md) to send a signed webhook.

## Setup

Follow the [README](../README.md#local-development). Existing checkouts should run `pnpm sources:key` once and restart the API. Migration 005 already defines the needed columns.

- SOURCE_ENCRYPTION_KEY is a private 32-byte key encoded as 64 hexadecimal characters. The local command generates it in the ignored apps/api/.env and preserves an existing value. Keep a secure backup. Replacing it without re-encrypting existing records makes their secrets unreadable. Supply the same key from a secret manager to all production API instances.
- INGEST_BASE_URL sets the public origin used for generated URLs, for example https://hooks.example.org. If omitted it defaults to the local API origin. The server appends /i/{sourceId}.
- For local HTTP cookies, check that apps/api/.env contains NODE_ENV=development.

## Requests

Send X-Workspace-Id with the workspace UUID on every request. Include X-CSRF-Protection: 1 on all writes, including API key writes. Send JSON for create and edit. The name must be 1–100 characters after trimming. The enabled flag is a boolean and defaults to true.

| Route | Allowed | Result |
| --- | --- | --- |
| GET /v1/sources | Member, owner or API key | 200 sources array, newest first, including disabled sources |
| POST /v1/sources | Owner or API key | 201 source and signing_secret |
| GET /v1/sources/:id | Member or owner | 200 source metadata |
| PATCH /v1/sources/:id | Owner | 200 updated source. Supply name, enabled or both |
| POST /v1/sources/:id/rotate-secret | Owner | 200 source and new signing_secret. Send no body |
| DELETE /v1/sources/:id | Owner | 200 success. Disables and hides the source while preserving events |

Sessions use the login cookie. For the two collection routes, an existing workspace API key can instead be sent as `Authorization: Bearer <key>`. The stored key_hash must be the lowercase hex SHA-256 digest of the token. Expired, revoked or mismatched keys return 401. An Authorization header takes precedence over the cookie. Owners can [manage API keys](workspaces.md#api-keys) in Settings.

Only creation and rotation return the signing secret. Save it immediately in a secret manager. PostgreSQL stores authenticated ciphertext bound to the workspace and source. The previous secret remains valid for 24 hours, until previous_secret_expires_at. Another rotation during that interval returns 409 ROTATION_PENDING. If a secret is compromised, disable the source immediately.

## Local walkthrough

Use Bash, curl and jq. Follow the [login walkthrough](api.md#try-authentication-locally) through step 4. Keep the same shell and cookie jar. These examples discard the secrets and create a disposable workspace.

```bash
wid=$(curl -fsS -b "$jar" "${headers[@]}" -d '{"name":"Source demo"}' "$base/v1/workspaces" | jq -er '.workspace.id')
sources="$base/v1/sources"
scope=(-b "$jar" -H "X-Workspace-Id: $wid" -H 'X-CSRF-Protection: 1')
sid=$(curl -fsS "${scope[@]}" -H 'Content-Type: application/json' -d '{"name":"Billing"}' "$sources" | jq -er '.source.id')
curl -fsS "${scope[@]}" "$sources" | jq
curl -fsS "${scope[@]}" "$sources/$sid" | jq
curl -fsS "${scope[@]}" -X PATCH -H 'Content-Type: application/json' -d '{"name":"Billing test","enabled":false}' "$sources/$sid" | jq
curl -fsS "${scope[@]}" -X POST "$sources/$sid/rotate-secret" | jq '.source'
curl -fsS "${scope[@]}" -X DELETE "$sources/$sid" | jq
curl -sS -i "${scope[@]}" "$sources/$sid"
```

Expect the final GET to return 404. The same status hides sources in other workspaces. Missing or malformed workspace IDs return 400, missing login returns 401 with a valid workspace header, and members attempting writes receive 403. Finish with [logout](api.md#5-log-out-and-check-revocation).

## Tests

Run `pnpm test:unit` for raw-body signature checks and `pnpm test:integration` for the API lifecycle, tenant isolation, concurrent rotation, API keys and event preservation. See [test setup](testing.md) for service configuration.
