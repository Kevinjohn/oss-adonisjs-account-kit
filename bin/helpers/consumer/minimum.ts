// Floor profile: configure, migrate and exercise the compatibility fixture on the exact peer floors.
import { createRequire } from 'node:module'
import { cp, mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { databaseEnvironment, installArchive } from './consumer_app.ts'
import { run } from './harness.ts'
import { withPostgresClient } from './postgres.ts'
import { type ConsumerCell, fixtureRoot, runRoot } from './settings.ts'

/** The migration names Lucid recorded in `adonis_schema` for the cell's database. */
async function appliedMigrations(appRoot: string, cell: ConsumerCell): Promise<string[]> {
  const query = 'select name from adonis_schema'
  if (cell.runDatabase) {
    return withPostgresClient(appRoot, cell.runDatabase, async (client) => {
      const result = await client.query(query)
      return result.rows.map((row: { name: string }) => row.name)
    })
  }
  const Database = createRequire(join(appRoot, 'package.json'))('better-sqlite3')
  const sqlite = new Database(join(appRoot, 'compatibility.sqlite'), { readonly: true })
  try {
    return sqlite
      .prepare(query)
      .all()
      .map((row: { name: string }) => row.name)
  } finally {
    sqlite.close()
  }
}

export async function runMinimumCompatibility(
  candidate: string,
  runName: string,
  cell: ConsumerCell
) {
  const appRoot = join(await runRoot(), runName)
  const compatibilityRoot = join(fixtureRoot, 'compatibility')
  await cp(compatibilityRoot, appRoot, { recursive: true })
  await mkdir(join(appRoot, 'tmp'), { recursive: true })
  const env = databaseEnvironment(cell)
  const installed = await installArchive(appRoot, candidate, cell)
  run('pnpm', ['run', 'configure'], appRoot, env)
  // The fixture configures Account Kit in code; the generated config needs an app's import map.
  await rm(join(appRoot, 'config/account_kit.ts'))
  const migrationFiles = await readdir(join(appRoot, 'database/migrations'))
  const migrations = migrationFiles
    .filter((file) => file.includes('_account_kit_'))
    .map((file) => `database/migrations/${file.replace(/\.ts$/, '')}`)
  if (migrations.length === 0) throw new Error('Configure generated no package migrations')
  run('pnpm', ['run', 'typecheck'], appRoot, env)
  run('pnpm', ['run', 'test:entry-points'], appRoot, env)
  run('pnpm', ['run', 'test:ace'], appRoot, env)
  const applied = await appliedMigrations(appRoot, cell)
  const missing = migrations.filter((name) => !applied.includes(name))
  if (missing.length > 0) throw new Error(`Lucid did not apply ${missing.join(', ')}`)
  run('pnpm', ['run', 'test'], appRoot, env)
  return {
    appRoot,
    installed,
    migrations: migrations.length,
    scenario:
      'exact-floor configure, package migrations, entry points, Ace command loading and runtime semantics',
  }
}
