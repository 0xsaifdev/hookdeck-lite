import { Kysely, PostgresDialect } from 'kysely'
import pg from 'pg'

// Add table types alongside their migrations.
type Database = Record<never, never>

export function createDatabase(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 2000,
    statement_timeout: 2000,
  })
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })
}
