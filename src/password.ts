import type { PasswordRules } from './types.ts'

export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 256

/** Count code points for password policy, bounding the work on overlong input. */
export function countPasswordCodePoints(value: string): number {
  // A code point occupies at most two UTF-16 code units.
  if (value.length > 2 * MAX_PASSWORD_LENGTH) return MAX_PASSWORD_LENGTH + 1
  return [...value].length
}

function scorePasswordStrength(estimatedBits: number): 0 | 1 | 2 | 3 | 4 {
  if (estimatedBits < 28) return 0
  if (estimatedBits < 50) return 1
  if (estimatedBits < 80) return 2
  if (estimatedBits < 110) return 3
  return 4
}

export function isPasswordAllowed(value: unknown, policy: PasswordRules): value is string {
  if (typeof value !== 'string') return false
  const length = countPasswordCodePoints(value)
  if (
    length < Math.max(MIN_PASSWORD_LENGTH, policy.minLength) ||
    length > Math.min(MAX_PASSWORD_LENGTH, policy.maxLength ?? MAX_PASSWORD_LENGTH)
  )
    return false
  const lower = /[a-z]/.test(value)
  const upper = /[A-Z]/.test(value)
  const numbers = /[0-9]/.test(value)
  const symbols = /[^A-Za-z0-9]/.test(value)
  if (policy.letters && !lower && !upper) return false
  if (policy.mixedCase && (!lower || !upper)) return false
  if (policy.numbers && !numbers) return false
  if (policy.symbols && !symbols) return false
  const characterPool =
    Number(lower) * 26 + Number(upper) * 26 + Number(numbers) * 10 + Number(symbols) * 33
  const estimatedBits = length * Math.log2(characterPool)
  return scorePasswordStrength(estimatedBits) >= policy.minScore
}
