# API

The local API listens on `http://127.0.0.1:3000`.

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/healthz`, `/health`, `/healthg` | Returns 200 while the API is running. |
| GET | `/readyz` | Returns 200 when PostgreSQL and Redis respond, otherwise 503. |

## Planned authentication routes

- `POST /v1/auth/signup` creates an account using email and password.
- `POST /v1/auth/login` authenticates the account and starts a session.
