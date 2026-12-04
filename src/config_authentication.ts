// Validates and defaults the authentication option.
import { DateTime } from 'luxon'
import { resolveThrottleBudget } from './config_budget.ts'
import { assertObject } from './config_assert.ts'
import { E_ACCOUNT_KIT_INVALID_CONFIGURATION } from './errors.ts'
import { isSqlIdentifier } from './sql_identifier.ts'
import { computeConfiguredExpiry } from './config_ttl.ts'
import type { AccountKitConfig, ResolvedAuthenticationConfig } from './types.ts'
import { freezeResolved } from './config_freeze.ts'

export function resolveAuthentication(
  config: Pick<AccountKitConfig, 'authentication'>
): ResolvedAuthenticationConfig | undefined {
  if (config.authentication === undefined) return undefined
  const auth = config.authentication
  assertObject(auth, 'authentication')
  if (auth.strategy !== 'session' && auth.strategy !== 'access_tokens')
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'authentication.strategy',
      'account_kit: authentication.strategy must be session or access_tokens'
    )
  if (typeof auth.guard !== 'string' || auth.guard.trim() === '')
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'authentication.guard',
      'account_kit: authentication.guard must name an existing guard'
    )
  // A present but undefined key is usually a missing policy member: refuse it, never allow all.
  if ('canAccess' in auth && typeof auth.canAccess !== 'function')
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'authentication.canAccess',
      'account_kit: authentication.canAccess must be a function; omit it to allow every account'
    )
  if (
    auth.tokenAbilities !== undefined &&
    (!Array.isArray(auth.tokenAbilities) ||
      auth.tokenAbilities.some((ability) => typeof ability !== 'string' || ability.trim() === ''))
  )
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'authentication.tokenAbilities',
      'account_kit: authentication.tokenAbilities must be non-empty strings'
    )
  const tokenExpiresIn = auth.tokenExpiresIn ?? '1h'
  if (auth.tokenExpiresIn !== undefined && auth.tokenExpiresIn !== 'provider')
    computeConfiguredExpiry('authentication.tokenExpiresIn', DateTime.utc(), auth.tokenExpiresIn)
  const tokenTable = auth.tokenTable ?? 'auth_access_tokens'
  if (typeof tokenTable !== 'string' || !isSqlIdentifier(tokenTable))
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'authentication.tokenTable',
      'account_kit: authentication.tokenTable must be a plain SQL identifier'
    )
  const tokenType = auth.tokenType === undefined ? 'auth_token' : auth.tokenType
  if (typeof tokenType !== 'string' || tokenType.trim() === '')
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'authentication.tokenType',
      'account_kit: authentication.tokenType must be a non-empty string'
    )
  const clientLimit = resolveThrottleBudget(
    auth.clientLimit,
    { requests: 10, duration: '1m' },
    'authentication.clientLimit'
  )
  const identityLimit = resolveThrottleBudget(
    auth.identityLimit,
    { requests: 5, duration: '1m' },
    'authentication.identityLimit'
  )
  const blockDuration = auth.identityLimit?.blockDuration ?? '20m'
  resolveThrottleBudget(
    { requests: 1, duration: blockDuration },
    { requests: 1, duration: '20m' },
    'authentication.identityLimit',
    'authentication.identityLimit.blockDuration'
  )
  const authentication: ResolvedAuthenticationConfig = {
    strategy: auth.strategy,
    guard: auth.guard,
    canAccess: auth.canAccess?.bind(auth) ?? (async () => true),
    clientLimit,
    identityLimit: freezeResolved({ ...identityLimit, blockDuration }),
    tokenAbilities: freezeResolved([...(auth.tokenAbilities ?? [])]),
    tokenExpiresIn: tokenExpiresIn === 'provider' ? null : tokenExpiresIn,
    tokenTable,
    tokenType,
  }
  return freezeResolved(authentication)
}
