// Account-state and address checks shared by proof inspection, consumption and export.
import { accountAddressState } from './account_projection.ts'
import type { AccountUser, UserId } from './types.ts'

export interface EmailVerificationRow {
  tokenable_id: UserId
  email: string
  current_email: string
  purpose: string
}

type EmailVerificationProof =
  | { purpose: 'activation'; email: string }
  | { purpose: 'email_change'; email: string; currentEmail: string }

export function expectedActivationProof(
  user: AccountUser
): Extract<EmailVerificationProof, { purpose: 'activation' }> | null {
  const state = accountAddressState(user)
  if (state.kind !== 'inactive_unclaimed' && state.kind !== 'active_unconfirmed') return null
  return { purpose: 'activation', email: state.email }
}

export function matchEmailVerificationProof(
  row: Pick<EmailVerificationRow, 'purpose' | 'email' | 'current_email'>,
  user: AccountUser
): EmailVerificationProof | null {
  if (row.current_email !== user.email) return null
  if (row.purpose === 'activation') {
    const expected = expectedActivationProof(user)
    return expected?.email === row.email ? expected : null
  }
  if (row.purpose === 'email_change') {
    const state = accountAddressState(user)
    if (state.kind === 'active_pending_email_change' && row.email === state.pendingEmail)
      return { purpose: 'email_change', email: row.email, currentEmail: state.email }
  }
  return null
}
