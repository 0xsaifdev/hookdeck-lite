# Hookdeck Lite

Fastify API in strict TypeScript with Kysely and PostgreSQL. The API runs today. The worker, dashboard and shared package are scaffolded for future development.

See the [folder guide](docs/design-notes.md), [API routes](docs/api.md) and [current limitations](docs/limitations.md).

## Local development

Use Node.js 22.18+ and pnpm 11.8.0. Docker Compose provides PostgreSQL and Redis on loopback ports 5433 and 6379. Skip the services command if you supply both services yourself.

```sh
cp -n apps/api/.env.example apps/api/.env
pnpm install
pnpm services:up
pnpm db:migrate
pnpm dev
```

The example credentials are for local development only. Adjust `apps/api/.env` for external services.

- [Liveness](http://127.0.0.1:3000/healthz) (also available at [`/healthg`](http://127.0.0.1:3000/healthg)) returns 200 while the API is running.
- [Readiness](http://127.0.0.1:3000/readyz) returns 200 when PostgreSQL and Redis respond, or 503 if either check fails.

Run `pnpm typecheck`, `pnpm test` and `pnpm build` from the repository root. Use `pnpm start` to run the compiled API. Stop the local services with `pnpm services:down`. PostgreSQL data persists in a named volume.

## Database migrations

Run `pnpm db:migrate` to apply pending migrations using DATABASE_URL from the environment or apps/api/.env. Run `pnpm db:rollback` to reverse one migration. Rolling back a table creation drops that table and its data.

The [Kysely schema](apps/api/src/db/schema.ts) mirrors the [PostgreSQL migrations](apps/api/src/db/migrations/). Add new numbered migrations for future changes. PostgreSQL maintains updated_at through triggers.

Set TEST_DATABASE_URL to a PostgreSQL test database and run `pnpm test` to include the migration integration test. It creates and removes a temporary schema and requires permission to create schemas. Without this variable the database test is skipped.
