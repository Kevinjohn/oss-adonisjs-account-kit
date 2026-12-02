// Validates the email verification settings.
import { E_ACCOUNT_KIT_INVALID_CONFIGURATION } from './errors.ts'
import type {
  AccountKitConfig,
  EmailVerificationCompletionMode,
  EmailVerificationConfig,
} from './types.ts'
import { freezeResolved } from './config_freeze.ts'

export const emailVerificationCompletionModes = [
  'set-password',
  'confirm-only',
] as const satisfies readonly EmailVerificationCompletionMode[]

export function resolveEmailVerification(
  config: AccountKitConfig
): Required<EmailVerificationConfig> {
  const settings = config.emailVerification === undefined ? {} : config.emailVerification
  if (!settings || typeof settings !== 'object' || Array.isArray(settings))
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'emailVerification',
      'account_kit: emailVerification must be an object'
    )
  const completionMode =
    settings.completionMode === undefined ? 'set-password' : settings.completionMode
  if (
    typeof completionMode !== 'string' ||
    !(emailVerificationCompletionModes as readonly string[]).includes(completionMode)
  )
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'emailVerification.completionMode',
      'account_kit: emailVerification.completionMode must be set-password or confirm-only'
    )
  return freezeResolved({ completionMode: completionMode as EmailVerificationCompletionMode })
}
