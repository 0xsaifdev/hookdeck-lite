# Running tests

## First run

From the repository root with dependencies installed and Docker running, use the local test configuration.

```sh
cp -n apps/api/.env.test.example apps/api/.env.test
pnpm services:up
pnpm test
```

Expect eighteen tests in thirteen files covering health checks, migrations, authentication, workspaces, source management, signatures, destination routing, URL validation, webhook ingestion, retries, delivery [safety controls](safety.md#verify-locally), [event browsing, replay, analytics](events.md), retention and a 50,000-row HTTP export. You do not need a running API or a separate migration command. Once configured, run `pnpm test` while services are up.

| Command | Scope | Services |
| --- | --- | --- |
| `pnpm test` | All tests once | PostgreSQL and Redis |
| `pnpm test:unit` | API and worker tests under src and tests/unit | None |
| `pnpm test:integration` | API tests under tests/integration | PostgreSQL and Redis |
| `pnpm test:watch` | Watch API tests for changes, press q to quit | PostgreSQL and Redis for the full suite |

## How isolation works

Vitest loads apps/api/.env.test automatically. The file is ignored by Git. Exported test variables take precedence. CI can supply both values directly.

- TEST_DATABASE_URL points to hookdeck_test on port 5433. The Compose startup command creates this database if missing, including on an existing volume. Development continues to use hookdeck. Each integration test creates a random schema, runs migrations and removes the schema afterward.
- TEST_REDIS_URL points to Redis logical database 1 on port 6379. Auth and workspace tests prefix keys per run and use expiration. The worker test starts its own uniquely named BullMQ queue and a loopback HTTP server. The development default is database 0.

For external services, use dedicated test URLs and grant the test role permission to create schemas in the test database. Never supply production credentials. For migration-only runs, only PostgreSQL is required.

## Troubleshooting

- **Missing or invalid variable** — check apps/api/.env.test against [the example](../apps/api/.env.test.example). Restart watch mode after changing values. Check for shell overrides if the file looks correct.
- **Cannot connect** — run `pnpm services:up` and check `docker compose -f infra/compose.yml ps`. Starting containers with plain Docker Compose bypasses the test database creation step.
- **Permission denied for database** — check that the test role can create schemas. Tests fail when a required service is unavailable. Use `pnpm test:unit` for offline work.

See [dashboard browser testing](dashboard.md#browser-test) for the separate `pnpm test:e2e` workflow.

## Docker smoke test

With Node.js 22.18+ and Docker Compose available, run `node infra/docker/smoke.mjs` from the repository root. Reserve loopback ports 33201–33203. The script builds a separate Compose project with a temporary encryption key and fresh database. It verifies startup, dashboard assets, authentication through Nginx, CSRF rejection, signed ingestion, forwarding headers, size limits, worker processing and CSV export. It deletes a paused test destination to exercise the worker without sending outbound traffic. The temporary containers, network and database volume are removed at the end. Build layers may remain cached.
