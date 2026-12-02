import type { AccountUser, CurrentAccount } from './types.ts'

type AccountAddressFields = Pick<AccountUser, 'email' | 'unverifiedEmail' | 'emailVerifiedAt'>

/** The address lifecycle derived from the adapter's account fields. */
export type AccountAddressState =
  | { kind: 'inactive_unclaimed'; email: string }
  | { kind: 'active_confirmed'; email: string }
  | { kind: 'active_pending_email_change'; email: string; pendingEmail: string; confirmed: boolean }
  | { kind: 'active_unconfirmed'; email: string }

/** A pending address equal to the sign-in address marks an account waiting to be claimed. */
export function accountAddressState(user: AccountAddressFields): AccountAddressState {
  const { email, unverifiedEmail, emailVerifiedAt } = user
  if (unverifiedEmail === email) return { kind: 'inactive_unclaimed', email }
  if (unverifiedEmail !== null)
    return {
      kind: 'active_pending_email_change',
      email,
      pendingEmail: unverifiedEmail,
      confirmed: emailVerifiedAt !== null,
    }
  return emailVerifiedAt === null
    ? { kind: 'active_unconfirmed', email }
    : { kind: 'active_confirmed', email }
}

/** An account is active unless it is waiting to be claimed. */
export function isActiveAccount(user: AccountAddressFields): boolean {
  return accountAddressState(user).kind !== 'inactive_unclaimed'
}

/** A confirmed sign-in address can coexist with a pending change to another address. */
export function hasConfirmedAddress(user: AccountAddressFields): boolean {
  const state = accountAddressState(user)
  return (
    state.kind === 'active_confirmed' ||
    (state.kind === 'active_pending_email_change' && state.confirmed)
  )
}

export function buildAccountProjection(user: AccountUser): CurrentAccount {
  return {
    id: user.id,
    email: user.email,
    unverifiedEmail: user.unverifiedEmail,
    hasPassword: user.hasPassword,
    active: isActiveAccount(user),
  }
}
