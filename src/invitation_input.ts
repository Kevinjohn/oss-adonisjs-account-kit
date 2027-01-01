import { E_ACCOUNT_KIT_INVALID_INPUT } from './errors.ts'

export const invitationRoleLength = { minLength: 1, maxLength: 64 } as const
export const invitationScopeLength = { minLength: 1, maxLength: 255 } as const
export const invitationPageSize = { minimum: 1, maximum: 100, default: 25 } as const

/** Direct callers supply opaque role text. Managed HTTP trims it before validation. */
export function isInvitationRole(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= invitationRoleLength.minLength &&
    value.length <= invitationRoleLength.maxLength
  )
}

/** Whether the caller delivers the link itself. Only an exact `{ deliver: 'manual' }` says so. */
export function isManualDelivery(options: unknown): boolean {
  if (options === undefined) return false
  if ((options as { deliver?: unknown } | null)?.deliver !== 'manual')
    throw new E_ACCOUNT_KIT_INVALID_INPUT('Invalid delivery')
  return true
}
