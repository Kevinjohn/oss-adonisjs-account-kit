// Single source of truth for social flow intents and sensitive-action purposes.
// Kept apart from social_providers.ts: that file is about who the provider is, this one about what the flow is for.
import type { SensitivePurpose, SocialIntent } from './types.ts'

/**
 * Every social flow intent a client can start or complete. The `social_transactions_state_check`
 * in the `create_social_transactions` migration template restates it, plus the stored-only
 * `registration` intent; a new value needs an alter-migration template there too.
 */
export const socialIntents = ['login', 'link', 'reauth', 'confirm'] as const

/**
 * Every purpose a recent-authentication proof can be issued for. The purpose CHECK constraints in
 * the `create_social_sensitive_proofs` and `create_social_transactions` migration templates restate
 * this list (`tests/social_enums.spec.ts` compares them). Applications keep the migrations they
 * generated, so a new value also needs a new alter-migration template that widens both
 * constraints.
 */
export const sensitivePurposes = [
  'social_link',
  'social_unlink',
  'password_change',
  'email_change',
  'account_export',
  'account_delete',
] as const

export function isSocialIntent(value: unknown): value is SocialIntent {
  return (socialIntents as readonly unknown[]).includes(value)
}

/** Intents a client may start; `confirm` only completes a pending link. */
export function isSocialBeginIntent(value: unknown): value is Exclude<SocialIntent, 'confirm'> {
  return isSocialIntent(value) && value !== 'confirm'
}

export function isSensitivePurpose(value: unknown): value is SensitivePurpose {
  return (sensitivePurposes as readonly unknown[]).includes(value)
}

/** Password accounts consume recent proofs when linking or unlinking a provider. */
export function isSocialPasswordProofPurpose(
  value: unknown
): value is 'social_link' | 'social_unlink' {
  return value === 'social_link' || value === 'social_unlink'
}
