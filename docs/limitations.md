# Current limitations

Health checks, account authentication, workspace management, source and destination management, webhook ingestion, outbound delivery, retries, [destination safety controls](safety.md), [event history, replay, CSV export, analytics](events.md) and [scheduled cleanup](worker.md#scheduled-maintenance) are implemented. Invitations are in-app only for existing accounts. Ownership transfer, workspace deletion, API key issuance and optional daily owner emails are pending.

The dashboard and shared package have workspace manifests and folders only. Docker Compose starts PostgreSQL and Redis. Start the API and [worker](worker.md) separately.
