// Which user-keyed package tables the account export reads, and which it leaves out and why.
import { packageTables } from '../../src/package_tables.ts'
import type { AccountExport } from '../../src/types.ts'

/**
 * The `table.column` entries `exportAccountData` reads, each with the export field a row of it
 * fills (`seedAccountRows` seeds one per user). The configured access-token table is not listed:
 * the application owns it, so the package migrations do not create it.
 */
export const exportedUserColumns: ReadonlyArray<{
  column: string
  exported: (document: AccountExport) => boolean
}> = [
  {
    column: `${packageTables.socialIdentities}.user_id`,
    exported: (document) => document.socialIdentities.length > 0,
  },
  {
    column: `${packageTables.accountInvitations}.inviter_id`,
    exported: (document) => document.invitationsSent.length > 0,
  },
  {
    column: `${packageTables.passwordResetTokens}.tokenable_id`,
    exported: (document) => document.pending.passwordReset,
  },
  {
    column: `${packageTables.emailVerificationTokens}.tokenable_id`,
    exported: (document) => document.pending.emailChange !== null,
  },
  {
    column: `${packageTables.accountSessions}.user_id`,
    exported: (document) => (document.sessions?.length ?? 0) > 0,
  },
]

/** The `table.column` entries the export deliberately leaves out, each with its reason. */
export const omittedUserColumns = [
  {
    column: `${packageTables.socialTransactions}.user_id`,
    reason: 'In-flight social sign-in state that expires within minutes.',
  },
  {
    column: `${packageTables.socialSensitiveProofs}.user_id`,
    reason: 'In-flight social sign-in state that expires within minutes.',
  },
  {
    column: `${packageTables.socialHandoffCodes}.user_id`,
    reason: 'In-flight social sign-in state that expires within minutes.',
  },
  {
    column: `${packageTables.loginLinkTokens}.tokenable_id`,
    reason: 'Magic sign-in links are single-use, short-lived secrets (15 minutes by default).',
  },
] as const
