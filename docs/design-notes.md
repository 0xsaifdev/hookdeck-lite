# Project structure

- `apps/api/src/app.ts` builds Fastify. Register feature routes here so tests can use Fastify injection.
- `apps/api/src/server.ts` starts the server and manages PostgreSQL and Redis connections.
- `apps/api/src/db.ts` creates the Kysely connection using types from `apps/api/src/db/schema.ts`. Add versioned schema changes in `apps/api/src/db/migrations/`.
- `apps/api/src/modules/` groups routes, business logic and queries by feature. Keep unit tests beside the code and database tests in `apps/api/tests/integration/`.
- `apps/worker/src/` separates queue setup, job scheduling, processors and outbound webhook delivery.
- `apps/web/src/app/` hosts the Next.js dashboard and CSV download route. The optional catch-all page selects screens from `src/components/`. Browser tests live in `apps/web/tests/`.
- `packages/shared/src/` holds schemas, types and constants used by multiple apps. Keep credentials and server configuration out of this package.
- `compose.yml` runs the full stack. `infra/compose.yml` supplies the PostgreSQL and Redis definitions for both workflows. `infra/docker/Dockerfile` builds the backend and dashboard images. `infra/nginx/` contains the gateway image and routing rules. CI workflows belong in `.github/workflows/`.

## Authentication

The auth module keeps HTTP handling in routes.ts and PostgreSQL account queries, Argon2id verification and Redis session management in service.ts. Session identity is global. Workspace routes must separately authorize membership.
