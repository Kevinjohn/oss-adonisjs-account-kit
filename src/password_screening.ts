import { createHash } from 'node:crypto'
import { commonPasswordHashes, longCommonPasswordHashes } from './common_password_hashes.ts'
import { E_ACCOUNT_KIT_COMMON_PASSWORD, E_ACCOUNT_KIT_CONTEXT_PASSWORD } from './errors.ts'
import type { PasswordRules } from './types.ts'

type PasswordField = 'password' | 'newPassword'

const digestBytes = 16
class CommonPasswordLookup {
  #tables: { common: Buffer; long: Buffer } | undefined

  includes(normalized: string): boolean {
    const digest = createHash('sha256').update(normalized).digest().subarray(0, digestBytes)
    this.#tables ??= {
      common: Buffer.from(commonPasswordHashes, 'base64'),
      long: Buffer.from(longCommonPasswordHashes, 'base64'),
    }
    return containsDigest(this.#tables.common, digest) || containsDigest(this.#tables.long, digest)
  }
}

const commonPasswords = new CommonPasswordLookup()

function normalizeForComparison(value: string): string {
  return value.normalize('NFKC').toLowerCase()
}

function containsDigest(table: Buffer, digest: Buffer): boolean {
  // Each packed table holds fixed-width digests sorted by byte value.
  let first = 0
  let last = table.length / digestBytes
  while (first < last) {
    const middle = Math.floor((first + last) / 2)
    const offset = middle * digestBytes
    const order = digest.compare(table, offset, offset + digestBytes)
    if (order === 0) return true
    if (order < 0) last = middle
    else first = middle + 1
  }
  return false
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
  if (policy.rejectCommon && commonPasswords.includes(normalized))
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
