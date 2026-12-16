import { E_ACCOUNT_KIT_INVALID_SESSION } from '../errors.ts'
import type { ManagedUser } from './guard.ts'

/**
 * Returns a guard result with the string or number identifier needed by managed routes.
 *
 * @throws {E_ACCOUNT_KIT_INVALID_SESSION} when the result has no usable identifier.
 */
export function requireManagedUser(value: unknown): ManagedUser {
  if (!value || typeof value !== 'object') throw new E_ACCOUNT_KIT_INVALID_SESSION()
  // The object has been checked and the optional property is still untrusted.
  const id = (value as { id?: unknown }).id
  if (typeof id !== 'number' && typeof id !== 'string') throw new E_ACCOUNT_KIT_INVALID_SESSION()
  // The identifier check above establishes the managed user shape.
  return value as ManagedUser
}

/**
 * Authenticates with the guard and maps a native unauthorized response to an invalid session.
 *
 * @throws {E_ACCOUNT_KIT_INVALID_SESSION} when the native guard denies access.
 * @throws {AggregateError} If the underlying guard reports multiple failures during authentication.
 */
export async function authenticate<User>(guard: { authenticate(): Promise<User> }): Promise<User> {
  try {
    return await guard.authenticate()
  } catch (error) {
    // Native unauthorized errors represent the same expected outcome as an invalid session.
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'E_UNAUTHORIZED_ACCESS'
    )
      throw new E_ACCOUNT_KIT_INVALID_SESSION()
    // Preserve other failures so callers can distinguish operational errors from invalid sessions.
    throw error
  }
}
