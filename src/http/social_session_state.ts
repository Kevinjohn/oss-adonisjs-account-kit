/**
 * Managed social state kept in the AdonisJS session. Each write rewrites the session's whole
 * pending-state list, so two social flows in flight on one session can drop each other's state.
 * This is an intended limit: support one in-flight social flow per browser session; the flow whose
 * state was lost fails its callback and restarts. No fix exists for stores that persist the whole
 * session at once, such as the cookie store.
 */
import { createHash } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import { E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID } from '../errors.ts'
import { isSocialProviderName } from '../social_providers.ts'
import { isSocialIntent } from '../social_enums.ts'
import { socialStateLifetimeMs } from '../social_shared.ts'
import { isClientVerifier } from '../client_challenge.ts'
import type { SocialIntent, SocialProviderName } from '../types.ts'
import { requireSession, type RequestSession } from './session_access.ts'

export type SessionSocialState = {
  verifier: string
  provider: SocialProviderName
  expiresAt: number
} & ({ phase: 'oauth_state'; intent: SocialIntent } | { phase: 'continuation' })

type SavedState<Phase extends SessionSocialState['phase']> = Extract<
  SessionSocialState,
  { phase: Phase }
>
type RememberedState = {
  [Phase in SessionSocialState['phase']]: Omit<SavedState<Phase>, 'expiresAt'> & {
    expiresAt?: number
  }
}[SessionSocialState['phase']]

interface PendingSessionState {
  key: string
  expiresAt: number
}

const pendingKey = 'accountKit.social.pendingStates'
const maxPendingStates = 8

function requireSocialSession(context: HttpContext): RequestSession {
  return requireSession(
    context,
    'Managed social session flow requires persistent AdonisJS session middleware'
  )
}

function deriveSocialStateKey(state: string): string {
  return `accountKit.social.${createHash('sha256').update(state).digest('hex')}`
}

function pruneAndListPendingStates(session: RequestSession): PendingSessionState[] {
  const raw = session.get(pendingKey)
  const now = Date.now()
  const states = Array.isArray(raw)
    ? raw.filter(
        (item): item is PendingSessionState =>
          item !== null &&
          typeof item === 'object' &&
          typeof item.key === 'string' &&
          typeof item.expiresAt === 'number'
      )
    : []
  const live = states.filter((item) => item.expiresAt > now)
  for (const item of states) if (item.expiresAt <= now) session.forget(item.key)
  if (live.length !== states.length) session.put(pendingKey, live)
  return live
}

export function rememberSessionState(
  context: HttpContext,
  state: string,
  value: RememberedState
): void {
  const session = requireSocialSession(context)
  const key = deriveSocialStateKey(state)
  const expiresAt = value.expiresAt ?? Date.now() + socialStateLifetimeMs
  const pending = pruneAndListPendingStates(session).filter((item) => item.key !== key)
  while (pending.length >= maxPendingStates) {
    const oldest = pending.shift()!
    session.forget(oldest.key)
  }
  session.put(key, { ...value, expiresAt })
  session.put(pendingKey, [...pending, { key, expiresAt }])
}

export function forgetSessionState(context: HttpContext, state: string): void {
  const session = requireSocialSession(context)
  const key = deriveSocialStateKey(state)
  session.forget(key)
  session.put(
    pendingKey,
    pruneAndListPendingStates(session).filter((item) => item.key !== key)
  )
}

export function requireSessionState<Phase extends SessionSocialState['phase']>(
  context: HttpContext,
  state: string,
  phase: Phase
): SavedState<Phase> {
  const session = requireSocialSession(context)
  const pending = pruneAndListPendingStates(session)
  const key = deriveSocialStateKey(state)
  const value = pending.some((item) => item.key === key) ? session.get(key) : undefined
  const stored = value && typeof value === 'object' ? (value as Partial<SessionSocialState>) : null
  if (
    !stored ||
    stored.phase !== phase ||
    !isClientVerifier(stored.verifier) ||
    !isSocialProviderName(stored.provider) ||
    typeof stored.expiresAt !== 'number' ||
    !Number.isFinite(stored.expiresAt) ||
    stored.expiresAt <= Date.now() ||
    (stored.phase === 'oauth_state' && !isSocialIntent(stored.intent))
  )
    throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
  return stored as SavedState<Phase>
}
