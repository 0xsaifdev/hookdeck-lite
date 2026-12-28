import { Kysely, PostgresDialect } from 'kysely'
import pg from 'pg'

import type { Database } from './db/schema.ts'

export function createDatabase(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 2000,
    statement_timeout: 2000,
  })
  pool.on('error', () => console.error('Idle PostgreSQL connection closed'))
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })
}
