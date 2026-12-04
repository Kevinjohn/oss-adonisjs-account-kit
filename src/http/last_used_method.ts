import type { HttpContext } from '@adonisjs/core/http'
import type { SocialProviderName } from '../types.ts'
import type { ManagedSocialExtension } from './social.ts'
import { getOptionalSession } from './session_access.ts'
import { isSocialProviderName } from '../social_providers.ts'
import type { ManagedEndpointName } from './routes.ts'
import { logRecoveryDiagnostic } from './response_helpers.ts'

const methodKey = 'accountKit.social.lastUsedMethod'

export async function readManagedMethod(context: HttpContext, extension: ManagedSocialExtension) {
  const method =
    (await extension.lastUsedMethod?.(context)) ?? getOptionalSession(context)?.get(methodKey)
  return method === 'password' ||
    (isSocialProviderName(method) && extension.providers.includes(method))
    ? method
    : null
}

/**
 * The built-in server-session hint, kept across a sign-out that clears the session. Only allowlisted
 * values survive, and a session that cannot be read or written never fails the sign-out.
 */
export function carryManagedMethodAcross(
  session: { get(key: string): unknown; put(key: string, value: string): void },
  clear: () => void
): void {
  let method: unknown
  try {
    method = session.get(methodKey)
  } catch {
    method = undefined
  }
  clear()
  if (method !== 'password' && !isSocialProviderName(method)) return
  try {
    session.put(methodKey, method)
  } catch {
    // The hint is a visitor preference; losing it cannot fail the sign-out.
  }
}

/**
 * A server-held visitor preference, never an account lookup or authentication signal. A failed
 * write is logged as `hint_write_failed` and cannot turn an established credential into a failed
 * login.
 */
export async function rememberManagedMethod(
  context: HttpContext,
  operation: ManagedEndpointName,
  method: 'password' | SocialProviderName,
  extension?: ManagedSocialExtension
): Promise<void> {
  try {
    getOptionalSession(context)?.put(methodKey, method)
  } catch {
    logRecoveryDiagnostic(context, operation, 'hint_write_failed')
  }
  try {
    await extension?.rememberLastUsedMethod?.(context, method)
  } catch {
    logRecoveryDiagnostic(context, operation, 'hint_write_failed')
  }
}
