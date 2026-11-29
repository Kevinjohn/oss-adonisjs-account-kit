import { createHash } from 'node:crypto'
import { commonPasswordHashes } from './common_password_hashes.ts'
import { E_ACCOUNT_KIT_COMMON_PASSWORD, E_ACCOUNT_KIT_CONTEXT_PASSWORD } from './errors.ts'
import type { PasswordRules } from './types.ts'

type PasswordField = 'password' | 'newPassword'

const digestBytes = 16
let commonDigests: Set<string> | undefined

function normalizeForComparison(value: string): string {
  return value.normalize('NFKC').toLowerCase()
}

function isCommonPassword(normalized: string): boolean {
  if (!commonDigests) {
    const packed = Buffer.from(commonPasswordHashes, 'base64')
    commonDigests = new Set()
    for (let offset = 0; offset < packed.length; offset += digestBytes) {
      commonDigests.add(packed.toString('hex', offset, offset + digestBytes))
    }
  }
  const digest = createHash('sha256').update(normalized).digest().subarray(0, digestBytes)
  return commonDigests.has(digest.toString('hex'))
}

function containsContextWord(normalized: string, words: readonly string[]): boolean {
  return words.some((word) => {
    const term = normalizeForComparison(word.trim())
    return Array.from(term).length >= 4 && normalized.includes(term)
  })
}

export function screenPasswordLocally(
  password: string,
  policy: PasswordRules,
  words: readonly string[] | undefined,
  field: PasswordField
): void {
  const normalized = normalizeForComparison(password)
  if (policy.rejectCommon && isCommonPassword(normalized))
    throw new E_ACCOUNT_KIT_COMMON_PASSWORD(field)
  if (
    (policy.contextWords && containsContextWord(normalized, policy.contextWords)) ||
    (words && containsContextWord(normalized, words))
  )
    throw new E_ACCOUNT_KIT_CONTEXT_PASSWORD(field)
}

export function screenAccountEmail(
  password: string,
  email: string,
  policy: PasswordRules,
  field: PasswordField
): void {
  if (!policy.rejectAccountEmail) return
  const localPart = email.slice(0, email.lastIndexOf('@'))
  if (containsContextWord(normalizeForComparison(password), [email, localPart]))
    throw new E_ACCOUNT_KIT_CONTEXT_PASSWORD(field)
}
