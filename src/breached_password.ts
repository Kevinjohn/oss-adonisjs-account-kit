import { createHash } from 'node:crypto'
import { debugBreachedPassword } from './debug.ts'
import {
  E_ACCOUNT_KIT_BREACHED_PASSWORD,
  E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE,
} from './errors.ts'
import { assertOutsideAccountKitTransaction } from './transaction.ts'
import type { BreachedPasswordPolicy } from './types.ts'

export const DEFAULT_BREACH_TIMEOUT_MS = 1000
const MAX_RANGE_BYTES = 128 * 1024

/** Why a range lookup gave no answer; logged without the URL, hash prefix or body. */
type LookupFailure = 'status' | 'oversize' | 'parse' | 'transport' | 'timeout'

async function readRange(response: Response): Promise<string | LookupFailure> {
  if (response.status !== 200) {
    await response.body?.cancel()
    return 'status'
  }
  if (!response.body) return 'parse'
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let body = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return body + decoder.decode()
      bytes += chunk.value.byteLength
      if (bytes > MAX_RANGE_BYTES) {
        await reader.cancel()
        return 'oversize'
      }
      body += decoder.decode(chunk.value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

function parseRange(body: string, suffix: string): boolean | undefined {
  let matched = false
  for (const line of body.trimEnd().split(/\r?\n/)) {
    const record = /^([0-9A-F]{35}):([0-9]+)$/i.exec(line)
    if (!record) return
    if (record[1].toUpperCase() === suffix && /[1-9]/.test(record[2])) matched = true
  }
  return matched
}

async function lookupBreach(
  password: string,
  timeoutMs: number
): Promise<boolean | { failure: LookupFailure }> {
  const hash = createHash('sha1').update(password).digest('hex').toUpperCase()
  const signal = AbortSignal.timeout(timeoutMs)
  let body: string | LookupFailure
  try {
    const response = await fetch(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`, {
      headers: { 'Add-Padding': 'true' },
      redirect: 'error',
      signal,
    })
    body = await readRange(response)
  } catch {
    // Transport errors can contain request details. Report a fixed error without a cause.
    return { failure: signal.aborted ? 'timeout' : 'transport' }
  }
  if (signal.aborted) return { failure: 'timeout' }
  if (body === 'status' || body === 'oversize' || body === 'parse') return { failure: body }
  return parseRange(body, hash.slice(5)) ?? { failure: 'parse' }
}

export async function screenBreachedPassword(
  password: string,
  policy: BreachedPasswordPolicy | undefined,
  field: 'password' | 'newPassword'
): Promise<void> {
  if (!policy) return
  assertOutsideAccountKitTransaction()
  const breached = await lookupBreach(password, policy.timeoutMs ?? DEFAULT_BREACH_TIMEOUT_MS)
  if (breached === true) throw new E_ACCOUNT_KIT_BREACHED_PASSWORD(field)
  if (breached === false) return
  debugBreachedPassword('Breached-password screening skipped (%s)', breached.failure)
  if (policy.failureMode === 'closed') throw new E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE()
}
