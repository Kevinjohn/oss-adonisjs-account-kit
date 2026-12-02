// The package-owned rows that belong to one user, and deleting them before the user row.
import { accessTokenOwner } from './access_token_owner.ts'
import { packageTables } from './package_tables.ts'
import type { ResolvedConfig, Trx, UserId } from './types.ts'

/**
 * Package tables with a row per user, in deletion order: handoff codes reference identities.
 * Social and sign-in link tables are always listed because their migrations are always installed,
 * and disabling a capability does not remove existing rows.
 */
export const userOwnedRows = [
  { table: packageTables.socialHandoffCodes, column: 'user_id' },
  { table: packageTables.socialSensitiveProofs, column: 'user_id' },
  { table: packageTables.socialTransactions, column: 'user_id' },
  { table: packageTables.socialIdentities, column: 'user_id' },
  { table: packageTables.passwordResetTokens, column: 'tokenable_id' },
  { table: packageTables.emailVerificationTokens, column: 'tokenable_id' },
  { table: packageTables.loginLinkTokens, column: 'tokenable_id' },
  { table: packageTables.accountSessions, column: 'user_id' },
] as const

/**
 * Delete every package row of the user explicitly rather than relying on foreign-key cascades,
 * which a custom schema may lack. A configured guard's token table may still exist after a
 * switch to sessions. Other guards may use overlapping IDs. The user's sent invitations follow
 * `accountDeletion.invitations`.
 */
export async function deleteUserRows(trx: Trx, config: ResolvedConfig, userId: UserId) {
  for (const { table, column } of userOwnedRows)
    await trx.from(table).where(column, userId).delete()
  const auth = config.authentication
  if (auth && (auth.strategy === 'access_tokens' || (await trx.schema.hasTable(auth.tokenTable))))
    await trx.from(auth.tokenTable).where(accessTokenOwner(auth, userId)).delete()
  const sent = trx.from(packageTables.accountInvitations).where('inviter_id', userId)
  if (config.accountDeletion.invitations === 'keep') await sent.update({ inviter_id: null })
  else await sent.delete()
}
