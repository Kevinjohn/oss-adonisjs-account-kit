/** Managed handlers for the account export and account deletion capabilities. */
import type { AccountExport } from '../types.ts'
import { E_ACCOUNT_KIT_POST_COMMIT, isCommittedFailure } from '../errors.ts'
import type { ManagedEndpointName } from './routes.ts'
import type { ManagedHandler } from './managed_types.ts'
import { logRecoveryDiagnostic } from './response_helpers.ts'
import { endSessionAfterCommit } from './session_end.ts'
import { accountProofValidator } from './validators.ts'

export const accountDataHandlers = {
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'account.data.export': async ({ context, kit, actorId, route }) => {
    const { currentPassword, recentProof } = await context.request.validateUsing(
      accountProofValidator,
      { data: context.request.body() }
    )
    let document: AccountExport
    try {
      document = await kit.accountData.export({ actorId: actorId!, currentPassword, recentProof })
    } catch (error) {
      if (!(error instanceof E_ACCOUNT_KIT_POST_COMMIT) || error.outcome?.kind !== 'account_export')
        throw error
      logRecoveryDiagnostic(context, route.name, 'followup_failed')
      document = error.outcome.document
    }
    context.response.header('Cache-Control', 'no-store')
    context.response.header('Content-Disposition', 'attachment; filename="account-export.json"')
    return context.response.ok(document)
  },
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'account.delete': async ({ context, kit, actorId, options, route }) => {
    const { currentPassword, recentProof } = await context.request.validateUsing(
      accountProofValidator,
      { data: context.request.body() }
    )
    try {
      await kit.accountData.delete({ actorId: actorId!, currentPassword, recentProof })
    } catch (error) {
      // The deletion committed even though a follow-up failed; end the session too.
      if (isCommittedFailure(error)) await endSessionAfterCommit(options.guard, context, route.name)
      throw error
    }
    await endSessionAfterCommit(options.guard, context, route.name)
    return context.response.noContent()
  },
} satisfies Partial<Record<ManagedEndpointName, ManagedHandler>>
