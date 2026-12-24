# Current limitations

Health checks and account authentication are implemented. The ten core tables have migrations and Kysely types. Workspace creation, webhook management and delivery are pending.

The worker, dashboard and shared package have workspace manifests and folders only. Docker Compose starts PostgreSQL and Redis. Run the API separately with `pnpm dev`.
