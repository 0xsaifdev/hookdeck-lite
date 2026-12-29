# Dashboard

For the full stack, follow the [Docker guide](docker.md) and skip the separate startup commands below.

For host development, follow [local setup](../README.md#local-development) through migration 014. Keep the API running on port 3000. In a second terminal run `pnpm web:dev` and open [the dashboard](http://127.0.0.1:3001/signup). Review [retention and queued deliveries](worker.md) before starting `pnpm worker:dev` in a third terminal. Ingestion works while the worker is stopped. Deliveries and replays wait for the worker.

Next.js forwards /v1 to the API on the same browser origin. To change the upstream, set API_ORIGIN to your trusted API origin in the web process, including during builds. The default is http://127.0.0.1:3000. Run `pnpm build` followed by `pnpm web:start` for a production build. Use HTTPS with production session cookies.

## First delivery

1. Sign up with a name, email and password of at least 15 characters. Create a workspace or accept an invitation. Use the workspace selector to switch teams.
2. In **Destinations**, add a public HTTPS receiver you control. Save the signing secret immediately. Set max attempts to 1 for a single-attempt failure test.
3. In **Sources**, create a source and save its separate signing secret. Under **Routes**, link the receiver. Copy the ingest URL and send a [signed event](ingestion.md).
4. In **Events**, apply filters and open a row to inspect the payload, headers and attempts. Date filters use UTC. CSV export uses the applied filters across all pages.
5. For a receiver returning 500, open **Dead letters** after attempts are exhausted. Edit the destination URL to point to a working receiver. Open the failed event, choose the receiver and confirm **Replay**. The timeline should retain the original failure alongside the successful attempt.
6. **Bulk replay** previews counts across all matching pages. Check the applied filters and counts carefully. Replays can repeat downstream effects. See [event semantics](events.md) for expiration and conflicts.
7. **Overview** shows 24-hour activity, destination performance and the current dead-letter count. Event details refresh every four seconds, lists every ten and overview every fifteen.

## Access

Owners manage sources, receivers, routes, members, retention and [API keys](workspaces.md#api-keys). Members can inspect and replay events. To join a workspace, send your account ID from Settings or the initial workspace form to its owner. Reload after the owner invites you and select Join.

## Browser test

Use the [dedicated test services](testing.md) with apps/api/.env.test configured. Stop the web development server first because the browser test also runs Next.js in apps/web.

```sh
pnpm --filter @hookdeck-lite/web exec playwright install chromium
pnpm test:e2e
```

Alternatively set CHROMIUM_PATH to an installed Chromium-compatible executable. The test starts a temporary API and dashboard on loopback ports 3217 and 3218. It uses an isolated PostgreSQL schema, Redis key prefix and BullMQ queue. It exercises signup, configuration, signed ingestion, failure, repair, replay, analytics, key management and logout. The test worker simulates receiver responses in process. No traffic goes to the example destination.
