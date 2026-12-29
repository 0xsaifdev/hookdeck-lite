# Current limitations

Health checks, account authentication, workspace management, source and destination management, webhook ingestion, outbound delivery, retries, [destination safety controls](safety.md), [event history, replay, CSV export, analytics](events.md) and [scheduled cleanup](worker.md#scheduled-maintenance) are implemented. Invitations are in-app only for existing accounts. Ownership transfer, workspace deletion, and optional daily owner emails are pending.

The root [Docker Compose stack](docker.md) is for local use. It uses development credentials, HTTP and loopback ports. Production HTTPS, deployment automation and backup recovery are pending. The shared package is still a placeholder.
