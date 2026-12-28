# Current limitations

Health checks, account authentication, workspace management, source and destination management, webhook ingestion, outbound delivery and retries are implemented. Invitations are in-app only for existing accounts. Ownership transfer, workspace deletion, API key issuance, replay, circuit breaking and per-destination token buckets are pending.

The dashboard and shared package have workspace manifests and folders only. Docker Compose starts PostgreSQL and Redis. Start the API and [worker](worker.md) separately.
