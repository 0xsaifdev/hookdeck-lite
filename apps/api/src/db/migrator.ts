import { promises as fs } from 'node:fs'
import path from 'node:path'
import { FileMigrationProvider, Migrator, type Kysely } from 'kysely'
import type { Database } from './schema.ts'

export function createMigrator(db: Kysely<Database>, migrationTableSchema?: string) {
  return new Migrator({
    db,
    migrationTableSchema,
    provider: new FileMigrationProvider({
      fs,
      path,
      migrationFolder: path.join(import.meta.dirname, 'migrations'),
    }),
  })
}
