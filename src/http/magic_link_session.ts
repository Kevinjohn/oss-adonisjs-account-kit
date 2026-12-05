/** Constant-size browser binding shared by outstanding managed magic links. */
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import type { EncryptionService } from '@adonisjs/core/types'
import { isClientVerifier } from '../client_challenge.ts'
import { E_ACCOUNT_KIT_INVALID_CONFIGURATION } from '../errors.ts'
import type { RequestSession } from './session_access.ts'

const key = 'accountKit.magicLink.verifier'
export const magicLinkVerifierPurpose = 'account-kit.magic-link.verifier'
type DerivedBinding = { version: 2; verifier: string }
type DatedBinding = { version: 1; verifier: string; expiresAt: number }
type BrowserSession = RequestSession & { sessionId?: unknown }

function parse(value: unknown): DerivedBinding | DatedBinding | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { version, verifier, expiresAt } = value as {
    version?: unknown
    verifier?: unknown
    expiresAt?: unknown
  }
  if (!isClientVerifier(verifier)) return undefined
  // The persisted proof owns expiry for derived bindings; snapshots may save out of order.
  if (version === 2) return { version, verifier }
  if (version !== undefined && version !== 1) return undefined
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= Date.now())
    return undefined
  return { version: 1, verifier, expiresAt }
}

function read(session: RequestSession): DerivedBinding | DatedBinding | undefined {
  const value = session.get(key)
  const binding = parse(value)
  // Old bare strings have no recoverable expiry; an invalid or expired binding is forgotten too.
  if (!binding && value !== undefined) session.forget(key)
  return binding
}

export function readMagicLinkVerifier(session: RequestSession): string | undefined {
  return read(session)?.verifier
}

export async function resolveMagicLinkVerifier(
  context: HttpContext,
  session: BrowserSession
): Promise<string> {
  const binding = read(session)
  if (binding?.version === 2) return binding.verifier
  if (typeof session.sessionId !== 'string' || session.sessionId === '')
    throw new InvalidArgumentsException('Managed magic links require a persistent session ID')
  const encryption: EncryptionService = await context.containerResolver.make('encryption')
  // Separate requests can load the same old session state. The framework's keyed index ensures
  // they still derive one verifier without treating the public session ID as PKCE material.
  try {
    const verifier = encryption.blindIndex(session.sessionId, magicLinkVerifierPurpose)
    if (!isClientVerifier(verifier))
      throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
        'encryption',
        'Managed session magic links require an encryption driver whose blindIndex returns a valid verifier'
      )
    return verifier
  } catch (error) {
    if (error instanceof E_ACCOUNT_KIT_INVALID_CONFIGURATION) throw error
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'encryption',
      'Managed session magic links require an encryption driver that supports blindIndex',
      { cause: error }
    )
  }
}

export function acknowledgeMagicLink(session: RequestSession, verifier: string) {
  session.put(key, { version: 2, verifier } satisfies DerivedBinding)
}
