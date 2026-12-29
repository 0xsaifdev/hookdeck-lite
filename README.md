# Hookdeck Lite

Fastify API in strict TypeScript with Kysely and PostgreSQL. The API accepts webhooks and a separate BullMQ worker delivers them.

See the [folder guide](docs/design-notes.md), [API routes](docs/api.md), [event operations](docs/events.md) and [current limitations](docs/limitations.md).

## Run the full stack with Docker

Use Docker Compose v2 or later with BuildKit. From the repository root, keep the existing `apps/api/.env` and its source encryption key. On a fresh checkout, initialize the file **once** with Node.js 22.18+.

```sh
cp -n apps/api/.env.example apps/api/.env
node apps/api/scripts/source-key.mjs
```

Stop any host API, dashboard and worker processes first. The default stack shares the local PostgreSQL volume. **Starting the worker processes pending deliveries and permanently removes expired data.** Review [worker retention](docs/worker.md#scheduled-maintenance) before startup.

```sh
docker compose up --build
```

Open [the dashboard](http://127.0.0.1:3001/signup) and check [API readiness](http://127.0.0.1:3001/readyz). Nginx serves all Docker HTTP traffic on port 3001. **Upgrading from the previous Compose stack?** Update API clients and webhook senders from port 3000 to 3001. Source IDs and secrets stay the same. Migrations run automatically. Press Ctrl+C to stop or use `docker compose down`. See the [Docker guide](docs/docker.md) for verification and troubleshooting.

## Local development

Use Node.js 22.18+ and pnpm 11.8.0. Docker Compose provides PostgreSQL and Redis on loopback ports 5433 and 6379. Skip the services command if you supply both services yourself.

```sh
cp -n apps/api/.env.example apps/api/.env
cp -n apps/api/.env.test.example apps/api/.env.test
pnpm install
pnpm sources:key
pnpm services:up
pnpm db:migrate
pnpm dev
```

Start the dashboard in a separate terminal with `pnpm web:dev` and open [http://127.0.0.1:3001](http://127.0.0.1:3001).

Before starting the worker, check [retention settings](docs/worker.md#scheduled-maintenance). Startup cleanup permanently deletes expired data. Review existing queued deliveries and pause any destinations you do not want to contact. In a separate terminal run `pnpm worker:dev` or, after building, `pnpm worker:start`. See the [worker guide](docs/worker.md).

The example credentials are for local development only. Adjust `apps/api/.env` for external services.

- [Liveness](http://127.0.0.1:3000/healthz) (also available at [`/healthg`](http://127.0.0.1:3000/healthg)) returns 200 while the API is running.
- [Readiness](http://127.0.0.1:3000/readyz) returns 200 when PostgreSQL and Redis respond, or 503 if either check fails.

Run `pnpm typecheck`, `pnpm test` and `pnpm build` from the repository root. Use `pnpm start` to run the compiled API. Stop the local services with `pnpm services:down`. PostgreSQL data persists in a named volume.

## Developer guides

- [Dashboard](docs/dashboard.md) covers setup, routing, replay and browser tests.
- [Safety and control](docs/safety.md) covers circuit breakers, rate limits, recovery and verification.
- [Workspace management](docs/workspaces.md) covers owner settings, invitations, member removal and isolation tests.
- [Webhook sources](docs/sources.md) covers signing keys, source access, rotation and soft deletion.
- [Webhook ingestion](docs/ingestion.md) covers request signing, duplicate detection, the local sender and storage checks.
- [Destinations](docs/destinations.md) covers routing links, receiver settings, URL checks and delivery health.

- [Database migrations](docs/migrations.md) covers the eleven tables, applying changes, inspecting migration history, testing constraints and reversing changes.
- [Authentication API](docs/api.md#authentication) describes the four endpoints and session rules. Follow the [curl walkthrough](docs/api.md#try-authentication-locally) to create an account, sign in, check the session and verify logout.
- [Testing](docs/testing.md) explains test services, watch mode and troubleshooting.
