// Creates and drops the PostgreSQL database that each consumer cell owns.
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { postgresSettings } from './settings.ts'

/** A client for one database on the consumer server, loaded from the app's own `pg`. */
export function pgClient(appRoot: string, databaseName: string) {
  const require = createRequire(join(appRoot, 'package.json'))
  const { Client } = require('pg')
  const server = postgresSettings()
  return new Client({
    host: server.host,
    port: Number(server.port),
    user: server.user,
    password: server.password || undefined,
    database: databaseName,
  })
}

/** Owns shutdown, including a failed connect that may have allocated a socket.
 * Operation failures precede shutdown failures in AggregateError.errors.
 */
export async function withPostgresClient<T>(
  appRoot: string,
  databaseName: string,
  operation: (client: ReturnType<typeof pgClient>) => Promise<T>
): Promise<T> {
  const client = pgClient(appRoot, databaseName)
  let result: T
  let failed = false
  let failure: unknown
  try {
    await client.connect()
    result = await operation(client)
  } catch (error) {
    failed = true
    failure = error
  }
  try {
    await client.end()
  } catch (error) {
    if (failed) {
      throw new AggregateError([failure, error], 'PostgreSQL operation and shutdown failed')
    }
    throw error
  }
  if (failed) throw failure
  return result!
}

/**
 * Runs an operation in a new, uniquely named database on the server and drops it afterwards.
 * `clientRoot` resolves the `pg` client; the server database is only used to check the server
 * major and to issue the create and drop. A database is dropped as soon as its creation
 * succeeded, even if that client then fails to close. A failed drop is reported with the
 * database name, after any operation failure.
 */
export async function withRunDatabase<T>(
  clientRoot: string,
  operation: (runDatabase: string) => Promise<T>
): Promise<T> {
  const serverDatabase = postgresSettings().database
  const runDatabase = `account_kit_consumer_${randomBytes(8).toString('hex')}`
  const failures: unknown[] = []
  let created = false
  let result: T
  try {
    await withPostgresClient(clientRoot, serverDatabase, async (client) => {
      const { rows } = await client.query('SHOW server_version_num')
      const versionNumber = Number(rows[0]?.server_version_num)
      if (Math.trunc(versionNumber / 10000) !== 16) {
        throw new Error(
          `Consumer PostgreSQL runs require PostgreSQL 16; the server reports ${rows[0]?.server_version_num}`
        )
      }
      await client.query(`CREATE DATABASE ${runDatabase}`)
      created = true
    })
    result = await operation(runDatabase)
  } catch (error) {
    failures.push(error)
  }
  if (created) {
    try {
      await withPostgresClient(clientRoot, serverDatabase, (client) =>
        client.query(`DROP DATABASE IF EXISTS ${runDatabase} WITH (FORCE)`)
      )
    } catch (error) {
      throw new AggregateError(
        [...failures, error],
        `Could not drop consumer database ${runDatabase}`
      )
    }
  }
  if (failures.length > 0) throw failures[0]
  return result!
}
