import { RuntimeException } from '@adonisjs/core/exceptions'
import { E_ACCOUNT_KIT_CAPABILITY_DISABLED } from './errors.ts'
import type { ResolvedAuthenticationConfig, ResolvedConfig } from './types.ts'

/** The authentication settings, or `E_ACCOUNT_KIT_CAPABILITY_DISABLED` when authentication is off. */
export function requireAuthentication(config: ResolvedConfig): ResolvedAuthenticationConfig {
  if (!config.authentication)
    throw new E_ACCOUNT_KIT_CAPABILITY_DISABLED('Authentication is disabled')
  return config.authentication
}

/**
 * The authentication settings when `guard` is the configured guard and strategy.
 *
 * @throws {RuntimeException} If the guard name or strategy differs from the configured one.
 */
export function requireConfiguredGuard(
  config: ResolvedConfig,
  guard: { name?: string; strategy?: 'session' | 'access_tokens' }
): ResolvedAuthenticationConfig {
  const auth = requireAuthentication(config)
  if (guard.strategy !== auth.strategy || guard.name !== auth.guard)
    throw new RuntimeException(`account_kit: expected ${auth.guard} ${auth.strategy} guard`)
  return auth
}
