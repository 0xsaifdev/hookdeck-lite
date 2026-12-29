# Database migrations

The first thirteen migrations define the PostgreSQL tables below. The API currently supports [authentication](api.md#authentication), [workspace management](workspaces.md), [sources](sources.md), [destinations](destinations.md) and [webhook ingestion](ingestion.md). Signup writes to users. Sessions and login counters live in Redis.

| Migration numbers | Tables | What the database enforces |
| --- | --- | --- |
| 001–004 | users, workspaces, memberships, api_keys | Case-insensitive email uniqueness, retention limits, one membership per user and workspace, unique API key hashes |
| 005–007 | sources, destinations, source_destinations | Positive delivery settings and unique routing links within a workspace |
| 008 | events | Unique non-null sender event IDs per source and workspace-scoped source references |
| 009–010 | deliveries, delivery_attempts | One original delivery per event and destination, separate replay records, unique attempt numbers per delivery |
| 011 | workspace_invitations | One pending invitation per workspace and registered user |
| 012 | destinations, deliveries | Adds a per-destination signing nonce, paired lease fields and an index for expired leases |
| 013 | destinations | Adds per-destination rate limits, consecutive failure counts, circuit state and probe leases |
| 014 | events, deliveries | Cleanup and history indexes, one successor per replayed delivery |

## Apply and verify

Run commands from the repository root with Node.js 22.18+, pnpm 11.8.0 and Docker Compose. If you supply your own services, set DATABASE_URL and REDIS_URL in apps/api/.env and skip the Compose commands. Exported environment variables take precedence over the file.

```sh
cp -n apps/api/.env.example apps/api/.env
pnpm install
pnpm sources:key
pnpm services:up
pnpm db:migrate
```

Check the target database before migrating. The example uses PostgreSQL on 127.0.0.1 port 5433. On an empty database expect thirteen successful Up entries. Run the command again and expect `No migrations to run.` The API does not apply migrations on startup.

For the default local Compose database, inspect the migration history and email index with these read-only commands.

```sh
docker compose -f infra/compose.yml exec -T postgres psql -U hookdeck -d hookdeck \
  -c 'SELECT name, timestamp FROM kysely_migration ORDER BY name;' \
  -c '\d users'
```

Look for names from 001_create_users through 014_event_operations and a unique index on lower(email). PostgreSQL also maintains updated_at on tables with that column.

## Test the migrations

Follow the [test setup](testing.md) once, then run the [migrations test](../apps/api/tests/integration/migrations.test.ts) from the repository root. The API server can stay stopped.

```sh
pnpm --filter @hookdeck-lite/api test tests/integration/migrations.test.ts
```

The test applies migrations twice, checks constraints, rolls back all migrations and reapplies them in a temporary schema.

**Manual rollback drops data.** On a disposable database only, `pnpm db:rollback` reverses the last applied migration. At version 014 rollback drops the three new indexes. At version 013 that removes rate limits, failure counters and active recovery state. Stop workers first. Rolling back 012 also removes signing nonces and invalidates receiver secrets. Prefer the automated rollback test above.

## When changing the schema

Add a numbered file with up and down functions in [migrations](../apps/api/src/db/migrations/). Keep previously applied migrations intact. Update the [Kysely types](../apps/api/src/db/schema.ts), [migration test](../apps/api/tests/integration/migrations.test.ts) and table above in the same change. Run `pnpm typecheck` and the migration test before merging.
