/** Constant-size browser binding shared by outstanding managed magic links. */
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import type { EncryptionService } from '@adonisjs/core/types'
import { isClientVerifier } from '../client_challenge.ts'
import type { RequestSession } from './session_access.ts'

const key = 'accountKit.magicLink.verifier'
type DerivedBinding = { version: 2; verifier: string }
type DatedBinding = { version: 1; verifier: string; expiresAt: number }
type BrowserSession = RequestSession & { sessionId?: unknown }

function read(session: RequestSession): DerivedBinding | DatedBinding | undefined {
  const value = session.get(key)
  if (value && typeof value === 'object') {
    const { version, verifier, expiresAt } = value as {
      version?: unknown
      verifier?: unknown
      expiresAt?: unknown
    }
    if (isClientVerifier(verifier)) {
      // The persisted proof owns expiry for derived bindings; snapshots may save out of order.
      if (version === 2) return { version, verifier }
      if (
        (version === undefined || version === 1) &&
        typeof expiresAt === 'number' &&
        Number.isFinite(expiresAt) &&
        expiresAt > Date.now()
      )
        return { version: 1, verifier, expiresAt }
    }
  }
  // Old bare strings have no recoverable expiry.
  if (value !== undefined) session.forget(key)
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
  return encryption.blindIndex(session.sessionId, 'account-kit.magic-link.verifier')
}

export function acknowledgeMagicLink(session: RequestSession, verifier: string) {
  session.put(key, { version: 2, verifier } satisfies DerivedBinding)
}
