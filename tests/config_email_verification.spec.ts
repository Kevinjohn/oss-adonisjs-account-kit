import { test } from '@japa/runner'
import { resolveConfig as defineConfig } from '../src/config.ts'
import { E_ACCOUNT_KIT_INVALID_CONFIGURATION } from '../src/errors.ts'
import type { AccountKitConfig } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { makeConfig, makeUsersAdapter } from './helpers/fakes.ts'

test.group('email verification config', (group) => {
  const kit = useTestApp(group)
  const base = (overrides: Partial<AccountKitConfig> = {}) =>
    makeConfig({
      users: makeUsersAdapter(kit.db, kit.hash),
      enabled: ['emailVerification'],
      ...overrides,
    })

  test('defaults completionMode to set-password and freezes the resolved block', ({ assert }) => {
    const resolved = defineConfig(base())
    assert.deepEqual(resolved.emailVerification, { completionMode: 'set-password' })
    assert.isTrue(Object.isFrozen(resolved.emailVerification))
  })

  test('accepts set-password and confirm-only completion modes', ({ assert }) => {
    for (const completionMode of ['set-password', 'confirm-only'] as const) {
      const resolved = defineConfig(base({ emailVerification: { completionMode } }))
      assert.deepEqual(resolved.emailVerification, { completionMode })
      assert.isTrue(Object.isFrozen(resolved.emailVerification))
    }
  })

  test('rejects non-object emailVerification and unsupported completionMode with exact field paths', ({
    assert,
  }) => {
    for (const emailVerification of [null, [], 'confirm-only', 123, true]) {
      try {
        defineConfig(base({ emailVerification: emailVerification as never }))
        assert.fail('expected configuration error')
      } catch (error) {
        assert.instanceOf(error, E_ACCOUNT_KIT_INVALID_CONFIGURATION)
        assert.equal(
          (error as InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>).field,
          'emailVerification'
        )
        assert.include((error as Error).message, 'emailVerification must be an object')
      }
    }

    for (const completionMode of ['', 'invalid', null, 42, true]) {
      try {
        defineConfig(base({ emailVerification: { completionMode: completionMode as never } }))
        assert.fail('expected configuration error')
      } catch (error) {
        assert.instanceOf(error, E_ACCOUNT_KIT_INVALID_CONFIGURATION)
        assert.equal(
          (error as InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>).field,
          'emailVerification.completionMode'
        )
        assert.include(
          (error as Error).message,
          'emailVerification.completionMode must be set-password or confirm-only'
        )
      }
    }
  })
})
