import { z } from 'zod'
import { createDatabase } from '../db.ts'
import { createMigrator } from './migrator.ts'

const direction = z.enum(['up', 'down']).parse(process.argv[2])
const url = z.url({ protocol: /^postgres(ql)?$/ }).parse(process.env.DATABASE_URL)
const db = createDatabase(url)

try {
  const migrator = createMigrator(db)
  const { results, error } = direction === 'up'
    ? await migrator.migrateToLatest()
    : await migrator.migrateDown()
  if (error) throw error
  for (const result of results ?? []) {
    console.log(result.direction, result.migrationName, result.status)
  }
  if (!results?.length) console.log('No migrations to run.')
} finally {
  await db.destroy()
}
