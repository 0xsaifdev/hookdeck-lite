# Project structure

- `apps/api/src/app.ts` builds Fastify. Register feature routes here so tests can use Fastify injection.
- `apps/api/src/server.ts` starts the server and manages PostgreSQL and Redis connections.
- `apps/api/src/db.ts` creates the Kysely connection using types from `apps/api/src/db/schema.ts`. Add versioned schema changes in `apps/api/src/db/migrations/`.
- `apps/api/src/modules/` groups routes, business logic and queries by feature. Keep unit tests beside the code and database tests in `apps/api/tests/integration/`.
- `apps/worker/src/` separates queue setup, job scheduling, processors and outbound webhook delivery.
- `apps/web/src/app/` groups public authentication pages and dashboard pages using Next.js route groups. The event detail route uses `events/[id]`.
- `packages/shared/src/` holds schemas, types and constants used by multiple apps. Keep credentials and server configuration out of this package.
- `infra/` holds local Compose configuration and future Dockerfiles and Nginx configuration. CI workflows belong in `.github/workflows/`.

## Starting with authentication

Create `routes.ts`, `service.ts` and `repository.ts` under `apps/api/src/modules/auth/` as needed. Keep HTTP handling in routes, password and session logic in the service, and Kysely queries in the repository. The users table is available. Add a sessions migration if using PostgreSQL-backed sessions.
