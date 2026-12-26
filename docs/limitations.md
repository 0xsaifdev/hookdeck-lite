# Current limitations

Health checks, account authentication, workspace management and webhook source management are implemented. Invitations are in-app only for existing accounts. Ownership transfer, workspace deletion, API key issuance, webhook ingestion, destination management and delivery are pending.

The worker, dashboard and shared package have workspace manifests and folders only. Docker Compose starts PostgreSQL and Redis. Run the API separately with `pnpm dev`.
