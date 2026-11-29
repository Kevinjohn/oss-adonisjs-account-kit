// Resolves the idle and absolute expiry settings for tracked browser sign-ins.
import { DateTime } from 'luxon'
import { E_ACCOUNT_KIT_INVALID_CONFIGURATION } from './errors.ts'
import { sessionTouchIntervalMs } from './session_tracking.ts'
import { computeConfiguredExpiry } from './config_ttl.ts'
import type { AccountKitConfig, ResolvedConfig } from './types.ts'
import { freezeResolved } from './config_freeze.ts'

export function resolveSessionManagement(
  config: AccountKitConfig
): ResolvedConfig['sessionManagement'] {
  const value = config.sessionManagement
  if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value)))
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'sessionManagement',
      'account_kit: sessionManagement must be an object'
    )
  const idleExpiry = value?.idleExpiry ?? '30d'
  const now = DateTime.utc()
  const idleDeadline = computeConfiguredExpiry('sessionManagement.idleExpiry', now, idleExpiry)
  if (idleDeadline.toMillis() - now.toMillis() <= sessionTouchIntervalMs)
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'sessionManagement.idleExpiry',
      `account_kit: sessionManagement.idleExpiry must be longer than ${sessionTouchIntervalMs / 60_000} minutes`
    )
  const absoluteExpiry = value?.absoluteExpiry
  if (absoluteExpiry === undefined) return freezeResolved({ idleExpiry })
  const absoluteDeadline = computeConfiguredExpiry(
    'sessionManagement.absoluteExpiry',
    now,
    absoluteExpiry
  )
  if (absoluteDeadline < idleDeadline)
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'sessionManagement.absoluteExpiry',
      'account_kit: sessionManagement.absoluteExpiry must be at least as long as idleExpiry'
    )
  return freezeResolved({ idleExpiry, absoluteExpiry })
}
