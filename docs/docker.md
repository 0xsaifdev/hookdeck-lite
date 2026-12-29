# Local Docker stack

Use [the root setup](../README.md#run-the-full-stack-with-docker) to create the local environment file and start all seven services. The first build downloads Node packages and compiles the applications. Subsequent builds reuse Docker layers and the pnpm cache.

| Service | Local address or expected state |
| --- | --- |
| nginx | http://127.0.0.1:3001 |
| dashboard | Internal port 3001, served through Nginx |
| api | Internal port 3000, check http://127.0.0.1:3001/readyz |
| worker | Running, with “Delivery worker started” in the logs |
| migrate | Exited with code 0 after applying pending migrations |
| postgres | 127.0.0.1 port 5433, stored in the pgdata volume |
| redis | 127.0.0.1 port 6379 |

The backend image runs the API, migration command and worker as separate processes. The dashboard uses a standalone Next.js build. The browser and webhook sender share the Nginx origin. Migrations wait for PostgreSQL. The API and worker wait for successful migrations and healthy Redis. The dashboard waits for API readiness.

## Nginx routing

Only Nginx publishes an HTTP port. The default origin is `http://127.0.0.1:3001`. When upgrading, update existing clients and senders that used port 3000. Copy the updated ingest URL from Sources. No source recreation or secret rotation is required.

| Path | Upstream |
| --- | --- |
| `/v1/*`, including `/v1/events/export` | Fastify API |
| `/i/:sourceId` and `/ingest/:sourceId` | Fastify webhook ingestion |
| `/healthz`, `/health`, `/healthg` and `/readyz` | Fastify health checks |
| Dashboard pages, `/_next/*` and `/download` | Next.js |

Nginx waits for both applications and checks API readiness and the login page. It streams responses, enforces the 1 MiB request limit and replaces incoming forwarding headers. Only the Docker API enables TRUST_PROXY for the nearest hop. Leave this disabled on a directly exposed API. The proxy runs as a non-root user with a read-only filesystem and temporary storage in memory.

## Start and verify

To test without starting the worker on your existing database, run the [isolated Docker smoke test](testing.md#docker-smoke-test).

For background operation, run these commands from the repository root.

```sh
docker compose config --quiet
docker compose up --build -d --wait
docker compose ps -a
docker compose logs --tail 20 migrate worker
docker compose exec nginx nginx -t
curl -fsS http://127.0.0.1:3001/readyz
```

Open [sign up](http://127.0.0.1:3001/signup), create a workspace and follow the [first delivery walkthrough](dashboard.md#first-delivery). To test without contacting a receiver, create just a source and send a [signed webhook](ingestion.md). The event appears in Events without delivery attempts.

## Configuration and data

- Keep a secure backup of SOURCE_ENCRYPTION_KEY with your database backups. Replacing it prevents access to existing source secrets and changes destination signing secrets. Only the API and worker load the local API environment file at runtime. Avoid sharing expanded Compose configuration or environment dumps.
- Compose sets service addresses, development mode and the local ingest origin. The defaults use the same project name and PostgreSQL volume as `pnpm services:up`. Check for custom database settings before switching workflows. The containers always use the bundled local database and Redis.
- To avoid collisions, override HOOKDECK_WEB_PORT, HOOKDECK_PG_PORT and HOOKDECK_REDIS_PORT. Use the same variables and project name for every command. For a separate stack, use `docker compose -p another-project` with distinct ports and set HOOKDECK_ENV_FILE to a separate API environment file.
- For host tests, run `pnpm services:up` to provision the dedicated test database as described in [testing](testing.md). Avoid running duplicate workers against the same queue.
- The default local stack permits development HTTP and uses local database credentials. Keep ports bound to loopback. External senders cannot reach the local ingest URL.

## Stop and troubleshoot

```sh
docker compose logs --tail 50 nginx api dashboard worker
docker compose down
```

The named PostgreSQL volume survives shutdown. Avoid the volumes removal flag unless intentionally discarding the database. Redis sessions and transient state may be lost on container recreation. The worker scans PostgreSQL for due jobs.

If the API fails to start, check the migration logs and make sure the existing encryption key contains 64 hexadecimal characters. On a fresh installation with no key, run the initialization steps in the README. For a port conflict, stop the competing host process or choose distinct ports. After changing code or configuration, repeat the build and startup command.
