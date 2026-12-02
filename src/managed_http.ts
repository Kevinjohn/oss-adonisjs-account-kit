import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
// Checks and the shared client budget used by the managed HTTP routes.
import { assertRegistrationAvailable } from './registration.ts'
import { isPasswordAllowed as matchesPasswordRules } from './password.ts'
import type { ServiceDependencies } from './service_dependencies.ts'
import { isCommittedFailure } from './errors.ts'

type Dependencies = Pick<ServiceDependencies, 'config' | 'throttler'>

export function createManagedHttp(deps: Dependencies) {
  const isPasswordAllowed = (value: unknown): value is string =>
    matchesPasswordRules(value, deps.config.passwordPolicy)

  return {
    /** The outcome of a revocation that committed before `error` was thrown, if any. */
    revocationOutcome(error: unknown): { current: boolean } | undefined {
      if (isCommittedFailure(error) && error.outcome?.kind === 'session_revocation')
        return { current: error.outcome.current }
    },
    /** Whether `value` is a string that meets the configured password policy. */
    passwordAllowed: isPasswordAllowed,
    /** How `emailVerification.complete` activates an account. */
    emailVerificationCompletionMode:
      deps.config.emailVerification?.completionMode ?? 'set-password',
    /** Checks that the configured availability permits this route's admission policy. */
    assertPublicRegistration: (hasAdmission: boolean): void =>
      assertRegistrationAvailable(deps.config, hasAdmission),
    /** Throws unless `guard` has the name and strategy set in the `authentication` config. */
    assertGuard: (guard: { name: string; strategy: 'session' | 'access_tokens' }): void => {
      const selected = deps.config.authentication
      if (!selected || selected.guard !== guard.name || selected.strategy !== guard.strategy)
        throw new RuntimeException(
          'Managed routes must use the configured existing authentication guard'
        )
    },
    /** Spend one request from the per-client budget of a managed endpoint. */
    consume: (input: { endpoint: string; clientKey: string }): Promise<void> => {
      if (!input.clientKey)
        return Promise.reject(
          new InvalidArgumentsException('Managed request client key is required')
        )
      return deps.throttler.consume(
        `managed:${input.endpoint}`,
        input.clientKey,
        deps.config.throttle
      )
    },
  }
}
