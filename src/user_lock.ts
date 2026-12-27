import { RuntimeException } from '@adonisjs/core/exceptions'
// Users table metadata and row locks taken before credential changes.
import { assertSQLiteWriterLock, isSQLiteDialect } from './transaction.ts'
import { isSqlIdentifier } from './sql_identifier.ts'
import type { ResolvedConfig, Trx, UserId, UsersAdapterMetadata } from './types.ts'

/** The slice of resolved config that locates and describes the users table. */
export type UsersStorage = Pick<ResolvedConfig, 'users' | 'usersTable' | 'emailConstraint'>

/** Physical metadata is explicit for custom adapters and model-derived for the maintained adapter. */
export async function requireUserMetadata(config: UsersStorage): Promise<UsersAdapterMetadata> {
  const metadata = config.users.resolveMetadata
    ? await config.users.resolveMetadata()
    : {
        table: config.usersTable,
        primaryKey: 'id' as const,
        emailConstraint: config.emailConstraint,
      }
  if (metadata.primaryKey !== 'id' || !isSqlIdentifier(metadata.table))
    throw new RuntimeException(
      'account_kit: adapter metadata must use a plain table name and physical id column'
    )
  return metadata
}

/** SQLite holds its writer lock from transaction start; other dialects lock physical rows here. */
export async function lockRow(trx: Trx, table: string, id: UserId): Promise<void> {
  if (isSQLiteDialect(trx.dialect.name)) {
    assertSQLiteWriterLock(trx)
    return
  }
  await trx.from(table).select('id').where('id', id).forUpdate().first()
}

export async function lockUser(trx: Trx, config: UsersStorage, id: UserId): Promise<void> {
  const metadata = await requireUserMetadata(config)
  await lockRow(trx, metadata.table, id)
}

/** Lock several accounts, each once, ascending by the string form of their ids. */
export async function lockUsers(trx: Trx, config: UsersStorage, ids: UserId[]): Promise<void> {
  const unique = new Map(ids.map((id) => [String(id), id]))
  for (const key of [...unique.keys()].sort()) await lockUser(trx, config, unique.get(key)!)
}
