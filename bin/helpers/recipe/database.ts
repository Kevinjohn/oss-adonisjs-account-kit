import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'

/** Check Lucid's selected connection before any recipe fixture can write or truncate data. */
export async function verifyRecipeDatabase(
  scaffold: string,
  app: { inTest: boolean; appRoot: URL },
  environment: string | undefined,
  connectionName: string,
  config: { client: string; connection?: unknown } | undefined
) {
  if (!app.inTest || environment !== 'test') throw new Error('Recipe requires test mode')
  if (connectionName !== 'sqlite' || config?.client !== 'better-sqlite3') {
    throw new Error('Recipe requires the starter SQLite connection')
  }
  const root = await realpath(scaffold)
  if ((await realpath(app.appRoot)) !== root) throw new Error('Unexpected recipe application root')
  const connection = config.connection
  const filename = join(scaffold, 'tmp/db.sqlite3')
  if (
    !connection ||
    typeof connection !== 'object' ||
    !('filename' in connection) ||
    connection.filename !== filename ||
    (await realpath(filename)) !== join(root, 'tmp/db.sqlite3')
  ) {
    throw new Error('Recipe requires the scaffold database at tmp/db.sqlite3')
  }
  const stats = await lstat(filename)
  if (!stats.isFile() || stats.nlink !== 1)
    throw new Error('Recipe requires an isolated database file')
}
