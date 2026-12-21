# Hookdeck Lite

Fastify API in strict TypeScript with Kysely and PostgreSQL. The workspace currently contains `apps/api`. The webhook routes, database schema, worker and dashboard are planned.

## Local development

Use Node.js 22.18+ and pnpm 11.8.0. Docker Compose provides PostgreSQL and Redis on loopback ports 5433 and 6379. Skip the services command if you supply both services yourself.

```sh
cp -n apps/api/.env.example apps/api/.env
pnpm install
pnpm services:up
pnpm dev
```

The example credentials are for local development only. Adjust `apps/api/.env` for external services.

- [Liveness](http://127.0.0.1:3000/healthz) (also available at [`/healthg`](http://127.0.0.1:3000/healthg)) returns 200 while the API is running.
- [Readiness](http://127.0.0.1:3000/readyz) returns 200 when PostgreSQL and Redis respond, or 503 if either check fails.

Run `pnpm typecheck`, `pnpm test` and `pnpm build` from the repository root. Use `pnpm start` to run the compiled API. Stop the local services with `pnpm services:down`. PostgreSQL data persists in a named volume.
