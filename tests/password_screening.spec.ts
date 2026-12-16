import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { mock } from 'node:test'
import { test } from '@japa/runner'
import { E_ACCOUNT_KIT_COMMON_PASSWORD, E_ACCOUNT_KIT_CONTEXT_PASSWORD } from '../src/errors.ts'
import { transaction } from '../src/transaction.ts'
import type { AccountKitConfig } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeService, tokenFrom } from './helpers/fakes.ts'
import { createBarrier } from './helpers/lock_coordination.ts'

const enabled = [
  'registration',
  'emailVerification',
  'passwordReset',
  'emailPasswordManagement',
  'invitations',
] satisfies NonNullable<AccountKitConfig['enabled']>
const acceptedPassword = 'Unique-Synthetic-Fixture-2026!'
const terms = ['Harbourstone', 'sky']

test('decodes both password tables on first use and retries the pair after a failed decode', async () => {
  const child = fileURLToPath(new URL('./helpers/password_lookup_child.ts', import.meta.url))
  await promisify(execFile)(process.execPath, ['--import=@poppinss/ts-exec', child])
}).timeout(10_000)

test.group('password-setting flows', (group) => {
  const kit = useTestApp(group)
  group.each.teardown(() => mock.restoreAll())

  function service(passwordPolicy: AccountKitConfig['passwordPolicy']) {
    return makeService(kit, { enabled, passwordPolicy, minRequestMs: 0 })
  }

  async function prepareFlows(passwordPolicy: AccountKitConfig['passwordPolicy']) {
    const { account } = service(passwordPolicy)
    const setup = service(undefined)
    const actor = await insertUser(kit, { email: 'change-identity@example.test' })
    const resetUser = await insertUser(kit, { email: 'reset-identity@example.test' })
    await setup.account.passwordReset.request({ email: resetUser.email, clientKey: 'screen-test' })
    const resetToken = tokenFrom(setup.recorder.calls.at(-1)!.args[1])
    await setup.account.invitations.send({
      actorId: actor.id,
      email: 'invite-identity@example.test',
      role: 'member',
    })
    const inviteToken = tokenFrom(setup.recorder.calls.at(-1)!.args[1])
    await setup.account.registration.register({
      email: 'claim-identity@example.test',
      password: acceptedPassword,
    })
    const claimToken = tokenFrom(setup.recorder.calls.at(-1)!.args[1])

    return [
      {
        localPart: 'signup-identity',
        run: (password: string, contextWords?: readonly string[]) =>
          account.registration.register({
            email: 'signup-identity@example.test',
            password,
            contextWords,
          }),
      },
      {
        localPart: 'invite-identity',
        run: (password: string, contextWords?: readonly string[]) =>
          account.invitations.accept({ token: inviteToken, password, contextWords }),
      },
      {
        localPart: 'change-identity',
        run: (newPassword: string, contextWords?: readonly string[]) =>
          account.emailPasswordManagement.changePassword({
            actorId: actor.id,
            currentPassword: 'password123',
            newPassword,
            contextWords,
          }),
      },
      {
        localPart: 'reset-identity',
        run: (password: string, contextWords?: readonly string[]) =>
          account.passwordReset.reset({ token: resetToken, password, contextWords }),
      },
      {
        localPart: 'claim-identity',
        run: (password: string, contextWords?: readonly string[]) =>
          account.emailVerification.complete({ token: claimToken, password, contextWords }),
      },
    ]
  }

  test('enforces bundled, configured, supplied and account email terms while preserving proofs', async ({
    assert,
  }) => {
    const flows = await prepareFlows({
      rejectCommon: true,
      rejectAccountEmail: true,
      contextWords: terms,
    })
    const transport = mock.method(globalThis, 'fetch', async () => {
      throw new Error('Unexpected network request')
    })
    for (const { localPart, run } of flows) {
      await assert.rejects(() => run('PassWord123'), E_ACCOUNT_KIT_COMMON_PASSWORD)
      await assert.rejects(() => run('long-HＡRＢOURSTONE-phrase'), E_ACCOUNT_KIT_CONTEXT_PASSWORD)
      await assert.rejects(
        () => run('synthetic-SeaCottage-fixture', [' SeaCottage ']),
        E_ACCOUNT_KIT_CONTEXT_PASSWORD
      )
      await assert.rejects(
        () => run(`synthetic-${localPart.toUpperCase()}-fixture`),
        E_ACCOUNT_KIT_CONTEXT_PASSWORD
      )
      await run(`${acceptedPassword}-sky`)
    }
    assert.equal(transport.mock.callCount(), 0)
  })

  test('waits for each enabled lookup before starting a database transaction', async ({
    assert,
  }) => {
    const flows = await prepareFlows({ breached: { failureMode: 'closed', timeoutMs: 3000 } })
    for (const { localPart, run } of flows) {
      const started = createBarrier('breach screening started')
      const release = createBarrier('release breach screening')
      const connection = mock.method(kit.db, 'connection')
      const lookup = mock.method(globalThis, 'fetch', async () => {
        started.signal()
        await release.promise
        return new Response(`${'A'.repeat(35)}:15`)
      })
      const operation = run(acceptedPassword)
      try {
        started.observe(operation)
        await started.promise
        assert.equal(lookup.mock.callCount(), 1, localPart)
        assert.equal(connection.mock.callCount(), 0, localPart)
      } finally {
        release.signal()
        try {
          await operation
        } finally {
          connection.mock.restore()
          lookup.mock.restore()
        }
      }
    }
  })

  test('refuses a nested password operation before sending a breach lookup', async ({ assert }) => {
    const { account } = service({ breached: { failureMode: 'closed' } })
    const lookup = mock.method(
      globalThis,
      'fetch',
      async () => new Response(`${'A'.repeat(35)}:15`)
    )
    await assert.rejects(
      () =>
        transaction(kit.db, () =>
          account.registration.register({
            email: 'nested@example.test',
            password: acceptedPassword,
          })
        ),
      /Account kit transactions cannot be nested/
    )
    assert.equal(lookup.mock.callCount(), 0)
    assert.lengthOf(await kit.db.from('users'), 0)
  })
})
