import type { ResolvedAuthenticationConfig, UserId } from './types.ts'

/** Native token providers scope rows in a shared table by type and owner. */
export function accessTokenOwner(auth: ResolvedAuthenticationConfig, userId: UserId) {
  return { type: auth.tokenType, tokenable_id: userId }
}
