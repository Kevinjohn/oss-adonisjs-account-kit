// Validates and defaults the passwordPolicy option.
import { E_ACCOUNT_KIT_INVALID_CONFIGURATION } from './errors.ts'
import type { AccountKitConfig, BreachedPasswordPolicy, PasswordRules } from './types.ts'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from './password.ts'
import { freezeResolved } from './config_freeze.ts'
import { DEFAULT_BREACH_TIMEOUT_MS } from './breached_password.ts'

export function resolvePasswordRules(
  config: Pick<AccountKitConfig, 'passwordPolicy'>
): PasswordRules {
  const passwordPolicy = {
    minLength: config.passwordPolicy?.minLength ?? 8,
    maxLength: config.passwordPolicy?.maxLength ?? null,
    letters: config.passwordPolicy?.letters ?? false,
    mixedCase: config.passwordPolicy?.mixedCase ?? false,
    numbers: config.passwordPolicy?.numbers ?? false,
    symbols: config.passwordPolicy?.symbols ?? false,
    minScore: config.passwordPolicy?.minScore ?? 0,
    rejectCommon:
      config.passwordPolicy?.rejectCommon === undefined
        ? false
        : config.passwordPolicy.rejectCommon,
    rejectAccountEmail:
      config.passwordPolicy?.rejectAccountEmail === undefined
        ? false
        : config.passwordPolicy.rejectAccountEmail,
  }
  if (
    config.passwordPolicy !== undefined &&
    (!config.passwordPolicy ||
      typeof config.passwordPolicy !== 'object' ||
      Array.isArray(config.passwordPolicy))
  )
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'passwordPolicy',
      'account_kit: passwordPolicy must be an object'
    )
  if (
    !Number.isSafeInteger(passwordPolicy.minLength) ||
    passwordPolicy.minLength < MIN_PASSWORD_LENGTH ||
    passwordPolicy.minLength > MAX_PASSWORD_LENGTH ||
    (passwordPolicy.maxLength !== null &&
      (!Number.isSafeInteger(passwordPolicy.maxLength) ||
        passwordPolicy.maxLength > MAX_PASSWORD_LENGTH ||
        passwordPolicy.maxLength < passwordPolicy.minLength))
  )
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'passwordPolicy',
      `account_kit: passwordPolicy lengths must stay within ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} and minLength must not exceed maxLength`
    )
  if (
    !Number.isSafeInteger(passwordPolicy.minScore) ||
    passwordPolicy.minScore < 0 ||
    passwordPolicy.minScore > 4
  )
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'passwordPolicy.minScore',
      'account_kit: passwordPolicy.minScore must be an integer from 0 to 4'
    )
  for (const key of [
    'letters',
    'mixedCase',
    'numbers',
    'symbols',
    'rejectCommon',
    'rejectAccountEmail',
  ] as const)
    if (typeof passwordPolicy[key] !== 'boolean')
      throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
        `passwordPolicy.${key}`,
        `account_kit: passwordPolicy.${key} must be boolean`
      )
  const contextWords = config.passwordPolicy?.contextWords
  if (
    contextWords !== undefined &&
    (!Array.isArray(contextWords) ||
      Array.from(contextWords).some((word) => typeof word !== 'string'))
  )
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'passwordPolicy.contextWords',
      'account_kit: passwordPolicy.contextWords must be an array of strings'
    )
  return freezeResolved({
    ...passwordPolicy,
    contextWords: freezeResolved([...(contextWords ?? [])]),
    breached: resolveBreachedPasswordPolicy(config.passwordPolicy?.breached),
  })
}

function resolveBreachedPasswordPolicy(
  options: BreachedPasswordPolicy | undefined
): BreachedPasswordPolicy | undefined {
  if (options === undefined) return undefined
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'passwordPolicy.breached',
      'account_kit: passwordPolicy.breached must be an object'
    )
  if (options.failureMode !== 'open' && options.failureMode !== 'closed')
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'passwordPolicy.breached.failureMode',
      'account_kit: passwordPolicy.breached.failureMode must be open or closed'
    )
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_BREACH_TIMEOUT_MS : options.timeoutMs
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3000)
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'passwordPolicy.breached.timeoutMs',
      'account_kit: passwordPolicy.breached.timeoutMs must be an integer from 1 to 3000'
    )
  return freezeResolved({ failureMode: options.failureMode, timeoutMs })
}
