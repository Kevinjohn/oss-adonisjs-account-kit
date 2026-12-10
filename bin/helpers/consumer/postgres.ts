// Creates and drops the PostgreSQL database that each consumer cell owns.
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { secret } from './settings.ts'

/** A client for one database on the consumer server, loaded from the app's own `pg`. */
export function pgClient(appRoot: string, databaseName: string) {
  const require = createRequire(join(appRoot, 'package.json'))
  const { Client } = require('pg')
  return new Client({
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? '55432'),
    user: process.env.DB_USER ?? 'account_kit',
    password: secret || undefined,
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
 * `clientRoot` resolves the `pg` client; the server's `DB_DATABASE` (default `package_test`)
 * is only used to issue the create and drop. Operation failures precede drop failures.
 */
export async function withRunDatabase<T>(
  clientRoot: string,
  operation: (runDatabase: string) => Promise<T>
): Promise<T> {
  const serverDatabase = process.env.DB_DATABASE ?? 'package_test'
  const runDatabase = `account_kit_consumer_${randomBytes(8).toString('hex')}`
  await withPostgresClient(clientRoot, serverDatabase, (client) =>
    client.query(`CREATE DATABASE ${runDatabase}`)
  )
  let result: T
  let failed = false
  let failure: unknown
  try {
    result = await operation(runDatabase)
  } catch (error) {
    failed = true
    failure = error
  }
  try {
    await withPostgresClient(clientRoot, serverDatabase, (client) =>
      client.query(`DROP DATABASE IF EXISTS ${runDatabase} WITH (FORCE)`)
    )
  } catch (error) {
    if (failed) {
      throw new AggregateError([failure, error], 'Consumer run and database drop failed')
    }
    throw error
  }
  if (failed) throw failure
  return result!
}
