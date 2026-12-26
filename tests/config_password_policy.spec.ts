import { test } from '@japa/runner'
import { E_ACCOUNT_KIT_INVALID_CONFIGURATION } from '../src/errors.ts'
import { resolveConfig as defineConfig } from '../src/config.ts'
import { useTestApp } from './helpers/app.ts'
import { makeConfig, makeUsersAdapter } from './helpers/fakes.ts'

test.group('password policy configuration', (group) => {
  const kit = useTestApp(group)

  test('keeps offline screening opt-in for application-owned configuration', ({ assert }) => {
    const users = makeUsersAdapter(kit.db, kit.hash)
    const { passwordPolicy } = defineConfig(makeConfig({ users }))
    assert.isFalse(passwordPolicy.rejectCommon)
    assert.isFalse(passwordPolicy.rejectAccountEmail)
  })

  test('rejects contradictory password-policy configuration', ({ assert }) => {
    const users = makeUsersAdapter(kit.db, kit.hash)
    for (const passwordPolicy of [
      { minLength: 257 },
      { maxLength: 257 },
      { minLength: 12, maxLength: 11 },
      { minScore: 5 as never },
      { symbols: 'yes' as never },
    ]) {
      assert.throws(
        () => defineConfig(makeConfig({ users, passwordPolicy })),
        E_ACCOUNT_KIT_INVALID_CONFIGURATION
      )
    }
  })
  test('validates screening options and freezes independent configuration copies', ({ assert }) => {
    const users = makeUsersAdapter(kit.db, kit.hash)
    const contextWords = ['Harbourstone']
    const breached = { failureMode: 'closed' as const }
    const { passwordPolicy } = defineConfig(
      makeConfig({ users, passwordPolicy: { contextWords, breached } })
    )
    contextWords.push('Another term')
    assert.deepEqual(passwordPolicy.contextWords, ['Harbourstone'])
    assert.isTrue(Object.isFrozen(passwordPolicy.contextWords))
    assert.deepEqual(passwordPolicy.breached, { failureMode: 'closed', timeoutMs: 1000 })
    assert.isTrue(Object.isFrozen(passwordPolicy.breached))
    assert.notStrictEqual(passwordPolicy.breached, breached)
    for (const [field, invalid] of [
      ['rejectCommon', { rejectCommon: null }],
      ['rejectAccountEmail', { rejectAccountEmail: 'yes' }],
      ['contextWords', { contextWords: ['valid', false] }],
      ['contextWords', { contextWords: 'invalid' }],
      ['breached', { breached: false }],
      ['breached.failureMode', { breached: {} }],
      ['breached.timeoutMs', { breached: { failureMode: 'open', timeoutMs: 0 } }],
      ['breached.timeoutMs', { breached: { failureMode: 'open', timeoutMs: 3001 } }],
      ['breached.timeoutMs', { breached: { failureMode: 'open', timeoutMs: 0.5 } }],
    ] as const) {
      const validate = () => defineConfig(makeConfig({ users, passwordPolicy: invalid as never }))
      assert.throws(validate, `account_kit: passwordPolicy.${field} must`)
    }
  })
})
