import { createHash } from 'node:crypto'
import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import { E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID } from '../src/errors.ts'
import {
  forgetSessionState,
  rememberSessionState,
  requireSessionState,
} from '../src/http/social_session_state.ts'

function sessionContext() {
  const store = new Map<string, unknown>()
  const context = {
    session: {
      get: (key: string) => store.get(key),
      put: (key: string, value: unknown) => store.set(key, value),
      forget: (key: string) => store.delete(key),
    },
  } as unknown as HttpContext
  return { context, store }
}

const stateKey = (state: string) =>
  `accountKit.social.${createHash('sha256').update(state).digest('hex')}`
const saved = {
  phase: 'oauth_state' as const,
  verifier: 'v'.repeat(43),
  intent: 'login' as const,
  provider: 'google' as const,
}

test.group('social session state', () => {
  test('returns a remembered state until it is forgotten', ({ assert }) => {
    const { context, store } = sessionContext()
    rememberSessionState(context, 'state-1', saved)
    assert.include(requireSessionState(context, 'state-1', 'oauth_state'), saved)
    forgetSessionState(context, 'state-1')
    assert.isFalse(store.has(stateKey('state-1')))
    assert.throws(
      () => requireSessionState(context, 'state-1', 'oauth_state'),
      E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID
    )
  })

  test('refuses unknown, unlisted, malformed and expired states', ({ assert }) => {
    const { context, store } = sessionContext()
    assert.throws(
      () => requireSessionState(context, 'never-issued', 'oauth_state'),
      E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID
    )

    // Stored, but missing from the pending list.
    rememberSessionState(context, 'unlisted', saved)
    store.set('accountKit.social.pendingStates', [])
    assert.throws(
      () => requireSessionState(context, 'unlisted', 'oauth_state'),
      E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID
    )

    // Each value differs from a valid record in one field only.
    const valid = { ...saved, expiresAt: Date.now() + 60_000 }
    rememberSessionState(context, 'control', saved)
    store.set(stateKey('control'), valid)
    assert.deepEqual(requireSessionState(context, 'control', 'oauth_state'), valid)
    for (const [index, value] of [
      'not-an-object',
      { ...valid, verifier: 7 },
      { ...valid, intent: undefined },
      { ...valid, intent: 'unsupported' },
      { ...valid, phase: 'continuation' },
      { ...valid, provider: 'unknown' },
      { ...valid, expiresAt: 'later' },
    ].entries()) {
      const state = `malformed-${index}`
      rememberSessionState(context, state, saved)
      store.set(stateKey(state), value)
      assert.throws(
        () => requireSessionState(context, state, 'oauth_state'),
        E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID
      )
    }

    // Listed as live, but the stored value has expired.
    rememberSessionState(context, 'expired', { ...saved, expiresAt: Date.now() + 60_000 })
    store.set(stateKey('expired'), { ...saved, expiresAt: Date.now() - 1 })
    assert.throws(
      () => requireSessionState(context, 'expired', 'oauth_state'),
      E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID
    )

    // Expired in the pending list: the stored value is dropped too.
    rememberSessionState(context, 'lapsed', { ...saved, expiresAt: Date.now() - 1 })
    assert.throws(
      () => requireSessionState(context, 'lapsed', 'oauth_state'),
      E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID
    )
    assert.isFalse(store.has(stateKey('lapsed')))
  })
})
