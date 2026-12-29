# Workspace management

Run `pnpm db:migrate` to apply migration 011, then `pnpm dev`. Use the [authentication walkthrough](api.md#try-authentication-locally) through step 4. Keep the same Bash terminal and cookie jar. All routes use the current session. Every POST, PATCH and DELETE requires `X-CSRF-Protection: 1`.

## Routes

Paths below are relative to `/v1/workspaces`. IDs are UUIDs. The creator becomes owner in the same transaction as workspace creation. Access is checked from current membership on each request.

| Method and path | Who | Success |
| --- | --- | --- |
| POST / | Signed-in user | 201 workspace with owner role |
| GET / | Signed-in user | 200 workspaces array, newest first, with caller roles |
| GET /:id | Member or owner | 200 workspace |
| PATCH /:id | Owner | 200 updated workspace |
| GET /:id/members | Member or owner | 200 members array with user_id, name and role |
| POST /:id/invitations | Owner | 201 invitation for a registered user_id |
| GET /:id/invitations | Owner | 200 pending invitations for this workspace |
| DELETE /:id/invitations/:invitationId | Owner | 200 success, invitation revoked |
| GET /invitations | Signed-in user | 200 caller's pending invitations with workspace names |
| POST /invitations/:invitationId/accept | Invitee | 200 workspace with member role |
| DELETE /:id/members/:userId | Owner | 200 success, member access removed immediately |

Creation requires a name of 1–100 characters after trimming. Optional retention_days and metadata_retention_days default to 30 and 90. Both must be positive 32-bit integers and metadata must last at least as long as payloads. PATCH accepts any nonempty subset of these three fields. The [worker](worker.md#scheduled-maintenance) enforces both settings on startup and nightly.

## Try it with two accounts

The examples require curl and jq. Use a local development instance. The test creates persistent accounts and a workspace. The second account supplies its user ID, which existing users can also find with GET /v1/auth/me.

```bash
ws="$base/v1/workspaces"
created=$(curl -fsS -b "$jar" "${headers[@]}" -d '{"name":"Demo team"}' "$ws")
id=$(jq -er '.workspace.id' <<< "$created")
curl -fsS -b "$jar" "$ws" | jq
curl -fsS -b "$jar" "${headers[@]}" -X PATCH -d '{"retention_days":14}' "$ws/$id" | jq
```

Expect role owner and an updated retention_days of 14. Sign in separately as the second user.

```bash
second=$(mktemp)
guest=$(printf '{"email":"guest-%s@example.org","password":"second local test password"}' "$(date +%s)")
uid=$(curl -fsS "${headers[@]}" -d "$guest" "$base/v1/auth/signup" | jq -er '.user.id')
curl -fsS "${headers[@]}" -d "$guest" -c "$second" "$base/v1/auth/login" | jq
invitation=$(curl -fsS -b "$jar" "${headers[@]}" -d "{\"user_id\":\"$uid\"}" "$ws/$id/invitations" | jq -er '.invitation.id')
curl -sS -i -b "$second" "$ws/$id"
curl -fsS -b "$second" "$ws/invitations" | jq
```

Expect 404 on the workspace until acceptance. Invitations stay pending until accepted or revoked. No email is sent.

```bash
csrf='X-CSRF-Protection: 1'
curl -fsS -X POST -H "$csrf" -b "$second" "$ws/invitations/$invitation/accept" | jq
curl -fsS -b "$second" "$ws/$id/members" | jq
curl -sS -i -X PATCH -b "$second" "${headers[@]}" -d '{"name":"Denied"}' "$ws/$id"
curl -fsS -X DELETE -H "$csrf" -b "$jar" "$ws/$id/members/$uid" | jq
curl -sS -i -b "$second" "$ws/$id"
curl -fsS -X POST -H "$csrf" -b "$second" "$base/v1/auth/logout"
rm -f "$second"
unset guest
```

Expect two members, 403 on the member's edit, then 404 after owner removal. Finish with [owner logout](api.md#5-log-out-and-check-revocation).

## Errors and automated checks

- 400 INVALID_INPUT covers malformed IDs, unexpected fields and invalid settings.
- 401 UNAUTHORIZED means the session is missing or expired.
- 403 CSRF means the write failed CSRF checks. OWNER_REQUIRED means a member attempted an owner action.
- 404 NOT_FOUND covers absent or inaccessible workspaces, unavailable invitations and attempts to remove an owner.
- 409 ALREADY_INVITED_OR_MEMBER means that user already has access or a pending invitation.

Follow the [test setup](testing.md) once, then run the [workspaces test](../apps/api/tests/integration/workspaces.test.ts) from the repository root. The API server can stay stopped.

```sh
pnpm --filter @hookdeck-lite/api test tests/integration/workspaces.test.ts
```

## API keys

Use an owner session. As with other workspace writes, send X-CSRF-Protection with value 1.

| Request | Result |
| --- | --- |
| GET /v1/workspaces/:id/keys | Non-revoked key metadata, including prefix, last use and expiration |
| POST /v1/workspaces/:id/keys | Send `{"name":"Automation"}` to receive 201 with key metadata and a one-time token |
| DELETE /v1/workspaces/:id/keys/:target | Revoke the key by UUID |

Save the token in a secret manager. Only its SHA-256 digest and display prefix are stored. New keys have no automatic expiry. They allow workspace event access, replay, analytics and supported source and destination operations. To rotate, issue a replacement, update clients and revoke the old key. Members receive 403 and other workspaces receive 404.
