// Social helpers shared by the identity, handoff and proof modules: dependencies, clock and actor.
import { DateTime } from 'luxon'
import { requireCurrentAccountInTransaction } from './authentication.ts'
import {
  E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID,
  E_ACCOUNT_KIT_SOCIAL_USER_NOT_FOUND,
} from './errors.ts'
import { socialProviderNames } from './social_providers.ts'
import { sqlTimestamp, type DialectSource } from './timestamps.ts'
import type {
  AccountUser,
  SocialCallbackResult,
  SocialIdentity,
  CurrentAccountInput,
  ResolvedConfig,
  SocialProviderName,
  Trx,
  UserId,
} from './types.ts'
import type { ServiceDependencies } from './service_dependencies.ts'

/** Public outcome and follow-ups belonging to one committed social transaction attempt. */
export interface SocialTransactionResult {
  result: SocialCallbackResult
  unverified?: UserId
  /** The sign-in retry for an account its social signup created and never activated. */
  activationRetry?: true
  accepted?: { invitationIds: number[]; userId: UserId }
  linkedNotice?: { user: AccountUser; relation: SocialIdentity }
}

export type Dependencies = ServiceDependencies
/** How long a social transaction and the browser session state that carries it stay valid. */
export const socialStateLifetimeMs = 10 * 60 * 1000
export const calculateSocialExpiry = (client: DialectSource) =>
  sqlTimestamp(client, DateTime.utc().plus({ milliseconds: socialStateLifetimeMs }))
export const readSqlTimestamp = (client: DialectSource) => sqlTimestamp(client, DateTime.utc())

export function listEnabledSocialProviders(config: ResolvedConfig): SocialProviderName[] {
  return socialProviderNames.filter(
    (name) => config.socialAuthentication?.providers[name] !== undefined
  )
}

export async function requireAuthenticatedUser(
  deps: Dependencies,
  current: CurrentAccountInput | undefined,
  trx: Trx
): Promise<AccountUser> {
  if (!current) throw new E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID()
  await requireCurrentAccountInTransaction(deps, current, trx)
  const user = await deps.config.users.findById(current.userId, trx)
  if (!user) throw new E_ACCOUNT_KIT_SOCIAL_USER_NOT_FOUND()
  return user
}
