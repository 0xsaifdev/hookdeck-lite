# Current limitations

Only the API health checks are implemented. The ten core tables have migrations and Kysely types. Authentication, webhook management and delivery are pending.

The worker, dashboard and shared package have workspace manifests and folders only. Docker Compose starts PostgreSQL and Redis. Run the API separately with `pnpm dev`.
