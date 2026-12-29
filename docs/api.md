# API

Host development uses `http://127.0.0.1:3000`. In the full Docker stack, use `http://127.0.0.1:3001` through Nginx. Set the base variable below for your workflow.

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/healthz`, `/health`, `/healthg` | Returns 200 while the API is running. |
| GET | `/readyz` | Returns 200 when PostgreSQL and Redis respond, otherwise 503. |

## Authentication

| Method | Path | Behavior |
| --- | --- | --- |
| POST | `/v1/auth/signup` | Creates a user (201). Duplicate email returns 409. |
| POST | `/v1/auth/login` | Returns the user and sets a new session cookie (200). Invalid credentials return 401. |
| GET | `/v1/auth/me` | Returns the signed-in user (200) or 401. |
| POST | `/v1/auth/logout` | Revokes the current session and clears the cookie (200), or returns 401 for an invalid session. |

Send `X-CSRF-Protection: 1` on every POST, including logout. The API rejects missing headers and cross-site browser POSTs with 403. Serve the dashboard and API on the same origin and keep credentialed cross-origin requests disabled.

Signup and login accept JSON with email and password. Signup accepts an optional name (1–100 characters), defaulting to the part before @. Email is trimmed and lowercased. New passwords must be 15–256 characters. The server uses Argon2id with 19 MiB, two passes and one lane. Signup requires a separate login.

```json
{"email":"owner@example.org","password":"replace with a long unique passphrase","name":"Owner"}
```

Signup, login and session lookup return `{"user":{"id":"…","name":"Owner","email":"owner@example.org"}}`. Errors include code and message. Validation errors return 400. Login allows five attempts per normalized email per 15 minutes, reset on success. Signup and login share a 60-request limit per IP per 15 minutes. A 429 includes Retry-After in seconds. Behind a reverse proxy, Fastify currently sees the proxy IP.

Sessions expire after seven days. Redis stores the user ID under a digest of the opaque cookie token. Losing Redis session data signs users out. Cookies are HTTP-only and SameSite=Strict. They use Secure and the __Host- prefix unless NODE_ENV=development for local HTTP.

## Try authentication locally

Complete [database setup](migrations.md#apply-and-verify) first. Check that apps/api/.env contains `NODE_ENV=development` for local HTTP, then run `pnpm dev` from the repository root. In a second Bash terminal, run the following blocks in order. Keep the hostname consistent so curl sends the cookie back to the same host.

### 1. Check readiness and prepare a test account

```bash
base=http://127.0.0.1:3000  # Use port 3001 with Docker Compose
curl -sS -i "$base/readyz"
jar=$(mktemp)
email="dev-$(date +%s)-$$@example.org"
credentials=$(printf '{"email":"%s","password":"local test passphrase only"}' "$email")
headers=(-H 'Content-Type: application/json' -H 'X-CSRF-Protection: 1')
```

Expect 200 and `{"status":"ready"}`. If you get 503, check PostgreSQL and Redis before continuing. Use disposable local credentials. Each run creates a persistent test account. The cookie jar and login response headers contain a session secret, so keep them private.

### 2. Sign up

```bash
curl -sS -i "$base/v1/auth/signup" "${headers[@]}" --data "$credentials"
```

Expect **201** with the user object shown above. With name omitted, the name matches the email prefix. Repeat the same request to verify **409 EMAIL_TAKEN**. Signup creates only the account. It does not start a session or create a workspace.

### 3. Log in and save the cookie

```bash
curl -sS -i "$base/v1/auth/login" "${headers[@]}" --data "$credentials" -c "$jar"
```

Expect **200**, the same user ID and a Set-Cookie header. The local cookie is named session. For HTTPS outside development it is __Host-session. To check rotation, repeat login with both `-b "$jar"` and `-c "$jar"`. The server revokes the supplied session and issues a new one.

### 4. Read the current account

```bash
curl -sS -i "$base/v1/auth/me" -b "$jar"
```

Expect **200** and the same user. Neither the password nor its hash should appear in the JSON. Omitting the cookie gives **401**.

### 5. Log out and check revocation

```bash
curl -sS -i -X POST "$base/v1/auth/logout" -H 'X-CSRF-Protection: 1' -b "$jar"
curl -sS -i "$base/v1/auth/me" -b "$jar"
rm -f "$jar"
unset credentials
```

Logout returns **200** with `{"success":true}`. The example deliberately keeps the old cookie in the jar until the second request. Expect **401** with the following JSON, confirming that the server revoked the session.

```json
{"code":"UNAUTHORIZED","message":"A valid session is required."}
```

After testing, stop the API with Ctrl+C and wait for it to exit before running `pnpm services:down`. Stopping PostgreSQL while the API still has open connections can trigger a connection error.

## Error checks

| HTTP | Code | How to reproduce or investigate |
| --- | --- | --- |
| 400 | INVALID_INPUT | Sign up with a short password or invalid email. Email length is limited to 254 characters. |
| 400 / 413 / 415 | INVALID_REQUEST | Send malformed JSON, exceed the 8192-byte signup or login limit, or use an unsupported content type. |
| 401 | INVALID_CREDENTIALS | Log in with an incorrect password or unknown email. Both return the same message. |
| 401 | UNAUTHORIZED | Call me or logout without a valid session. Check cookie storage, hostname, HTTPS and expiration. |
| 403 | CSRF | Omit X-CSRF-Protection on a POST or send Sec-Fetch-Site set to cross-site. |
| 409 | EMAIL_TAKEN | Register the same email with different capitalization. |
| 429 | RATE_LIMIT | Make five failed logins for one email, then try again. Wait for Retry-After before retrying. |
| 503 | AUTH_UNAVAILABLE | Check service connectivity and confirm migrations ran against the API database. |

## Automated authentication test

Follow the [test setup](testing.md) once, then run the [auth test](../apps/api/tests/integration/auth.test.ts) from the repository root. The API server can stay stopped.

```sh
pnpm --filter @hookdeck-lite/api test tests/integration/auth.test.ts
```

The [authentication test](../apps/api/tests/integration/auth.test.ts) checks password hashing, validation, duplicate emails, CSRF, cookie flags, session rotation, logout and login throttling. It uses a temporary PostgreSQL schema and randomly prefixed Redis keys that expire.

## Webhook sources

See [source management](sources.md) for the six routes under `/v1/sources`, workspace selection, permissions and a curl walkthrough. Run `pnpm sources:key` once after creating apps/api/.env and before starting the API.

## Destinations

Use the [destination API guide](destinations.md) to manage receivers under `/v1/destinations`, connect them to sources and inspect delivery health. Link changes and deletion require an owner session.

## Webhook ingestion

Send a signed POST to `/i/:sourceId` or `/ingest/:sourceId`. Both accept raw bodies up to 1 MiB and return 202 after storage. See [signing examples, retries and error codes](ingestion.md).

## Safety and control

Set `rate_limit_per_second` on destination creation or PATCH. GET `/v1/destinations/:id/health` reports circuit state, consecutive failures, cooldown expiry and whether a recovery probe is running. See [examples and recovery behavior](safety.md).

## Event operations

See [event history, replay, CSV export and analytics](events.md) for filters, response fields and runnable examples.

See [workspace API keys](workspaces.md#api-keys) for owner-only key creation, listing and revocation.
