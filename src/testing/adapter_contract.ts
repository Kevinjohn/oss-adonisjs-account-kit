import type { AdapterContractFixture } from '../types_testing.ts'
import assert from 'node:assert/strict'
import { RuntimeException } from '@adonisjs/core/exceptions'
import { DateTime } from 'luxon'
import type { Trx, UserId, UsersAdapter } from '../types.ts'

function assertSameUser(
  actual: Awaited<ReturnType<UsersAdapter['findById']>>,
  expected: Awaited<ReturnType<UsersAdapter['findById']>>
): void {
  assert.ok(actual)
  assert.ok(expected)
  assert.deepEqual(
    {
      id: actual.id,
      email: actual.email,
      unverifiedEmail: actual.unverifiedEmail,
      hasPassword: actual.hasPassword,
      emailVerifiedAt: actual.emailVerifiedAt?.toMillis() ?? null,
    },
    {
      id: expected.id,
      email: expected.email,
      unverifiedEmail: expected.unverifiedEmail,
      hasPassword: expected.hasPassword,
      emailVerifiedAt: expected.emailVerifiedAt?.toMillis() ?? null,
    }
  )
}

/**
 * Reusable conformance checks for a UsersAdapter. This helper depends only on Node, Luxon,
 * and adapter types; consumers provide transaction, model-hook, and package-lock fixtures. When
 * the adapter has `resolveMetadata`, the user row is read from the table it names under the
 * package lock; when it has `listVisibleIds`, every user is paged through with `after`; when it
 * has `findByIds`, the batch must agree with `findById`.
 *
 * @example
 * ```ts
 * import { usersAdapterContract } from '@kevinjohn/adonisjs-account-kit/testing/adapter_contract'
 * import { test } from '@japa/runner'
 *
 * test('honours the users adapter contract', async () => {
 *   await usersAdapterContract(adapterFixture)()
 * })
 * ```
 */
export function usersAdapterContract(fixture: AdapterContractFixture): () => Promise<void> {
  return () => assertContract(fixture)
}

async function assertContract(fixture: AdapterContractFixture): Promise<void> {
  const prefix =
    fixture.emailPrefix ?? `adapter-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const email = `${prefix}@example.test`
  const password = 'contract-password-one'
  // UTC, like every value the package writes; a local value would hide a zone shift on read.
  const verifiedAt = DateTime.utc().startOf('second')
  /** Padded and upper-cased, so the adapter has to normalize it. */
  const messy = (address: string) => ` ${address.toUpperCase()} `
  /** Create attributes with the fixture's registration data, when it has any. */
  const createAttrs = (
    attributes: Omit<Parameters<UsersAdapter['create']>[0], 'registrationData'>
  ): Parameters<UsersAdapter['create']>[0] => ({
    ...attributes,
    ...(fixture.registrationData !== undefined
      ? { registrationData: fixture.registrationData }
      : {}),
  })

  const created = await fixture.transaction(async (trx) => {
    const user = await fixture.adapter.create(
      createAttrs({ email: messy(email), password, unverifiedEmail: null }),
      trx
    )
    const read = await fixture.adapter.findByEmail(email.toUpperCase(), trx)
    assertSameUser(read, user)
    await fixture.adapter.markEmailVerified(user.id, verifiedAt, trx)
    assert.equal(await fixture.adapter.verifyPassword(user.id, password, trx), true)
    assert.equal(await fixture.adapter.verifyPassword(user.id, 'incorrect-password', trx), false)
    return (await fixture.adapter.findById(user.id, trx))!
  })

  if (fixture.stringIds) assert.equal(typeof created.id, 'string', 'string ids should round-trip')
  const seededIds: UserId[] = [created.id]
  assert.equal(created.email, email, 'created addresses should be normalized')
  assert.equal(created.hasPassword, true)
  assert.equal(created.emailVerifiedAt?.toMillis(), verifiedAt.toMillis())

  const storedPassword = await fixture.storedPassword(created.id)
  assert.ok(storedPassword, 'the model should persist a password')
  assert.notEqual(storedPassword, password, 'the model hook should hash before persistence')
  assert.equal(await fixture.verifyPassword(storedPassword, password), true)

  const byId = await fixture.adapter.findById(created.id)
  assertSameUser(byId, created)
  assertSameUser(await fixture.adapter.findByEmail(messy(email)), created)

  await assert.rejects(
    fixture.transaction((trx) =>
      fixture.adapter.create(
        createAttrs({ email: email.toUpperCase(), password, unverifiedEmail: null }),
        trx
      )
    ),
    'normalized duplicate addresses should violate the unique constraint'
  )

  const rolledBackEmail = `${prefix}-create-rollback@example.test`
  await assert.rejects(
    fixture.transaction(async (trx) => {
      await fixture.adapter.create(
        createAttrs({ email: rolledBackEmail, password, unverifiedEmail: null }),
        trx
      )
      assert.ok(await fixture.adapter.findByEmail(rolledBackEmail, trx))
      throw new RuntimeException('create rollback')
    }),
    /create rollback/
  )
  assert.equal(await fixture.adapter.findByEmail(rolledBackEmail), null, 'create must use trx')

  const changedEmail = `${prefix}-rollback@example.test`
  await assert.rejects(
    fixture.transaction(async (trx) => {
      await fixture.adapter.setEmail(created.id, changedEmail, trx)
      throw new RuntimeException('contract rollback')
    }),
    /contract rollback/
  )
  assertSameUser(await fixture.adapter.findById(created.id), created)
  assert.equal(await fixture.adapter.findByEmail(changedEmail), null)

  const normalizedChangedEmail = `${prefix}-committed@example.test`
  const changedEmailInput = messy(normalizedChangedEmail)
  const afterEmailChange = await fixture.transaction(async (trx) => {
    await fixture.adapter.setEmail(created.id, changedEmailInput, trx)
    const read = await fixture.adapter.findById(created.id, trx)
    assert.ok(read)
    assert.equal(read.email, normalizedChangedEmail, 'setEmail should normalize addresses')
    const newEmailLookup = await fixture.adapter.findByEmail(normalizedChangedEmail, trx)
    assert.equal(
      newEmailLookup?.id,
      created.id,
      'setEmail should update the email lookup inside the transaction'
    )
    assert.equal(
      await fixture.adapter.findByEmail(email, trx),
      null,
      'the old address should stop resolving inside the transaction'
    )
    return read
  })
  assert.equal(afterEmailChange.email, normalizedChangedEmail)
  const committedEmailChange = await fixture.adapter.findById(created.id)
  const committedEmailLookup = await fixture.adapter.findByEmail(normalizedChangedEmail)
  assertSameUser(committedEmailChange, afterEmailChange)
  assert.equal(
    committedEmailLookup?.id,
    created.id,
    'setEmail should persist the normalized address after commit'
  )
  assert.equal(await fixture.adapter.findByEmail(email), null)

  const changedVerifiedAt = afterEmailChange.emailVerifiedAt!.plus({ minutes: 1 })
  await assert.rejects(
    fixture.transaction(async (trx) => {
      await fixture.adapter.markEmailVerified(created.id, changedVerifiedAt, trx)
      const read = await fixture.adapter.findById(created.id, trx)
      assert.equal(read?.emailVerifiedAt?.toMillis(), changedVerifiedAt.toMillis())
      throw new RuntimeException('verification rollback')
    }),
    /verification rollback/
  )
  assertSameUser(await fixture.adapter.findById(created.id), afterEmailChange)

  const afterVerification = await fixture.transaction(async (trx) => {
    await fixture.adapter.markEmailVerified(created.id, changedVerifiedAt, trx)
    const read = await fixture.adapter.findById(created.id, trx)
    assert.equal(read?.emailVerifiedAt?.toMillis(), changedVerifiedAt.toMillis())
    return read
  })
  const committedVerification = await fixture.adapter.findById(created.id)
  assertSameUser(committedVerification, afterVerification)
  assert.equal(
    committedVerification?.emailVerifiedAt?.toMillis(),
    changedVerifiedAt.toMillis(),
    'markEmailVerified should persist its value after commit'
  )

  await fixture.assertLockBlocksWriter(afterVerification.id, (trx) =>
    fixture.acquireAccountLock(afterVerification.id, trx)
  )

  // The package locks and reads users through `resolveMetadata`, so it must name the table and
  // row the adapter writes.
  if (fixture.adapter.resolveMetadata) {
    const metadata = await fixture.adapter.resolveMetadata()
    assert.equal(metadata.primaryKey, 'id', 'resolveMetadata must name the id primary key')
    const locked = await fixture.transaction(async (trx) => {
      await fixture.acquireAccountLock(afterVerification.id, trx)
      return trx
        .from(metadata.table)
        .select('id', 'email')
        .where('id', afterVerification.id)
        .first()
        .catch((error: unknown) =>
          assert.fail(
            `resolveMetadata names table ${metadata.table}, which cannot be read: ${error}`
          )
        )
    })
    assert.equal(
      locked?.email,
      afterVerification.email,
      'resolveMetadata must name the table the adapter writes'
    )
  }

  const nextPassword = 'contract-password-two'
  await assert.rejects(
    fixture.transaction(async (trx) => {
      await fixture.adapter.setPassword(afterVerification.id, nextPassword, trx)
      throw new RuntimeException('password rollback')
    }),
    /password rollback/
  )
  await fixture.transaction(async (trx) =>
    assert.equal(
      await fixture.adapter.verifyPassword(afterVerification.id, password, trx),
      true,
      'a rolled-back setPassword keeps the old password'
    )
  )
  await fixture.transaction((trx) =>
    fixture.adapter.setPassword(afterVerification.id, nextPassword, trx)
  )
  const updatedStoredPassword = await fixture.storedPassword(afterVerification.id)
  assert.ok(updatedStoredPassword)
  assert.notEqual(updatedStoredPassword, nextPassword)
  assert.equal(await fixture.verifyPassword(updatedStoredPassword, nextPassword), true)
  assert.equal(await fixture.verifyPassword(updatedStoredPassword, password), false)
  await fixture.transaction(async (trx) => {
    assert.equal(
      await fixture.adapter.verifyPassword(afterVerification.id, nextPassword, trx),
      true
    )
    assert.equal(await fixture.adapter.verifyPassword(afterVerification.id, password, trx), false)
  })

  // A ready hash from `hashPassword` is stored as is by `create` and `setPasswordHash`.
  if (fixture.adapter.hashPassword) {
    const hashPassword = fixture.adapter.hashPassword.bind(fixture.adapter)
    const setPasswordHash = fixture.adapter.setPasswordHash?.bind(fixture.adapter)
    assert.ok(setPasswordHash, 'hashPassword requires setPasswordHash')
    const preparedPassword = 'contract-password-prepared'
    const preparedHash = await hashPassword(preparedPassword)
    assert.notEqual(preparedHash, preparedPassword, 'hashPassword must not return the plaintext')
    const preparedEmail = `${prefix}-prepared@example.test`
    const prepared = await fixture.transaction((trx) =>
      fixture.adapter.create(
        createAttrs({
          email: preparedEmail,
          unverifiedEmail: null,
          password: null,
          passwordHash: preparedHash,
        }),
        trx
      )
    )
    assert.equal(prepared.hasPassword, true)
    seededIds.push(prepared.id)
    assert.equal(
      await fixture.storedPassword(prepared.id),
      preparedHash,
      'create must store a passwordHash as is'
    )
    await fixture.transaction(async (trx) =>
      assert.equal(await fixture.adapter.verifyPassword(prepared.id, preparedPassword, trx), true)
    )
    const nextHash = await hashPassword('contract-password-prepared-two')
    await assert.rejects(
      fixture.transaction(async (trx) => {
        await setPasswordHash(prepared.id, nextHash, trx)
        throw new RuntimeException('hash rollback')
      }),
      /hash rollback/
    )
    assert.equal(await fixture.storedPassword(prepared.id), preparedHash)
    await fixture.transaction((trx) => setPasswordHash(prepared.id, nextHash, trx))
    assert.equal(
      await fixture.storedPassword(prepared.id),
      nextHash,
      'setPasswordHash must store the hash as is'
    )
    await fixture.transaction(async (trx) => {
      assert.equal(
        await fixture.adapter.verifyPassword(prepared.id, 'contract-password-prepared-two', trx),
        true
      )
      assert.equal(await fixture.adapter.verifyPassword(prepared.id, preparedPassword, trx), false)
    })
  }

  const inactiveEmail = `${prefix}-inactive@example.test`
  const inactive = await fixture.transaction((trx) =>
    fixture.adapter.create(
      createAttrs({
        email: messy(inactiveEmail),
        unverifiedEmail: messy(inactiveEmail),
        password: null,
      }),
      trx
    )
  )
  seededIds.push(inactive.id)
  assert.equal(inactive.email, inactiveEmail)
  assert.equal(inactive.unverifiedEmail, inactiveEmail)
  assert.equal(inactive.hasPassword, false)
  assert.equal(inactive.emailVerifiedAt, null)
  assert.equal(await fixture.storedPassword(inactive.id), null)
  await fixture.transaction(async (trx) =>
    assert.equal(
      await fixture.adapter.verifyPassword(inactive.id, '', trx),
      false,
      'a password-less user never verifies'
    )
  )
  assertSameUser(await fixture.adapter.findById(inactive.id), inactive)

  const pendingEmail = `${prefix}-pending@example.test`
  await assert.rejects(
    fixture.transaction(async (trx) => {
      await fixture.adapter.setUnverifiedEmail(inactive.id, messy(pendingEmail), trx)
      const pending = await fixture.adapter.findById(inactive.id, trx)
      assert.equal(pending?.unverifiedEmail, pendingEmail)
      throw new RuntimeException('pending address rollback')
    }),
    /pending address rollback/
  )
  assertSameUser(await fixture.adapter.findById(inactive.id), inactive)
  await fixture.transaction((trx) =>
    fixture.adapter.setUnverifiedEmail(inactive.id, messy(pendingEmail), trx)
  )
  const persistedPending = await fixture.adapter.findById(inactive.id)
  assert.equal(persistedPending?.unverifiedEmail, pendingEmail)
  await assert.rejects(
    fixture.transaction(async (trx) => {
      await fixture.adapter.setUnverifiedEmail(inactive.id, null, trx)
      const cleared = await fixture.adapter.findById(inactive.id, trx)
      assert.equal(cleared?.unverifiedEmail, null)
      throw new RuntimeException('pending clear rollback')
    }),
    /pending clear rollback/
  )
  const restoredPending = await fixture.adapter.findById(inactive.id)
  assert.equal(restoredPending?.unverifiedEmail, pendingEmail)
  await fixture.transaction((trx) => fixture.adapter.setUnverifiedEmail(inactive.id, null, trx))
  const persistedClear = await fixture.adapter.findById(inactive.id)
  assert.equal(persistedClear?.unverifiedEmail, null)
  await fixture.transaction((trx) =>
    fixture.adapter.setUnverifiedEmail(inactive.id, pendingEmail, trx)
  )
  const pendingVerification = await fixture.adapter.findById(inactive.id)
  await assert.rejects(
    fixture.transaction(async (trx) => {
      await fixture.adapter.markEmailVerified(inactive.id, verifiedAt, trx)
      const verified = await fixture.adapter.findById(inactive.id, trx)
      assert.equal(verified?.unverifiedEmail, null, 'markEmailVerified must clear pending email')
      assert.equal(verified?.emailVerifiedAt?.toMillis(), verifiedAt.toMillis())
      throw new RuntimeException('verification rollback')
    }),
    /verification rollback/
  )
  assertSameUser(await fixture.adapter.findById(inactive.id), pendingVerification)
  await fixture.transaction((trx) =>
    fixture.adapter.markEmailVerified(inactive.id, verifiedAt, trx)
  )
  const activated = await fixture.adapter.findById(inactive.id)
  assert.equal(activated?.unverifiedEmail, null, 'markEmailVerified must clear pending email')
  assert.equal(activated?.emailVerifiedAt?.toMillis(), verifiedAt.toMillis())

  // `findByIds` is optional; it must answer exactly as `findById` does for every id.
  if (fixture.adapter.findByIds) {
    const findByIds = fixture.adapter.findByIds.bind(fixture.adapter)
    const assertMatchesFindById = async (ids: UserId[], trx?: Trx) => {
      const found = await findByIds(ids, trx)
      for (const id of ids) {
        const expected = await fixture.adapter.findById(id, trx)
        const actual = found.get(id)
        if (expected) assertSameUser(actual ?? null, expected)
        else assert.equal(actual, undefined, `findByIds must omit user ${id}`)
      }
      for (const id of found.keys())
        assert.ok(ids.includes(id), 'findByIds must key users by the ids passed in')
    }
    const { size } = await findByIds([])
    assert.equal(size, 0, 'findByIds must accept an empty list')

    let uncommittedId: UserId | undefined
    await assert.rejects(
      fixture.transaction(async (trx) => {
        const uncommitted = await fixture.adapter.create(
          createAttrs({
            email: `${prefix}-batch@example.test`,
            password: null,
            unverifiedEmail: null,
          }),
          trx
        )
        uncommittedId = uncommitted.id
        await assertMatchesFindById([created.id, uncommitted.id], trx)
        throw new RuntimeException('batch rollback')
      }),
      /batch rollback/
    )
    assert.ok(uncommittedId !== undefined)
    // Both the stored id and its string form, a repeat, and an id that no longer exists.
    await assertMatchesFindById([...seededIds, created.id, ...seededIds.map(String), uncommittedId])
  }

  // `listVisibleIds` is optional; inventories page through every user with it, 500 at a time.
  if (fixture.adapter.listVisibleIds) {
    const listVisibleIds = fixture.adapter.listVisibleIds.bind(fixture.adapter)
    const listed: UserId[] = []
    const seen = new Set<string>()
    for (let page = 1; ; page++) {
      assert.ok(page <= 10_000, 'listVisibleIds must reach the end of the users table')
      const ids = await listVisibleIds(listed.at(-1), 500)
      assert.ok(ids.length <= 500, 'listVisibleIds returned more than limit ids')
      if (ids.length === 0) break
      for (const id of ids) {
        assert.ok(
          !seen.has(String(id)),
          `listVisibleIds repeated user ${id}; it must list ids strictly after \`after\``
        )
        seen.add(String(id))
        listed.push(id)
      }
    }
    const positions = seededIds.map((id) =>
      listed.findIndex((other) => String(other) === String(id))
    )
    for (const [index, position] of positions.entries())
      assert.ok(position !== -1, `listVisibleIds must list user ${seededIds[index]}`)
    // A short page after a listed user starts at the next listed user. With two seeded users, the
    // later one has a predecessor.
    const position = Math.max(...positions)
    const next = await listVisibleIds(listed[position - 1], 2)
    assert.ok(next.length <= 2, 'listVisibleIds returned more than limit ids')
    assert.equal(
      String(next[0]),
      String(listed[position]),
      'listVisibleIds must list ids strictly after `after`'
    )
  }

  if (fixture.registrationUpdate) {
    const update = fixture.registrationUpdate
    const updateRegistrationData = fixture.adapter.updateRegistrationData?.bind(fixture.adapter)
    assert.ok(updateRegistrationData, 'registrationUpdate needs updateRegistrationData')
    const before = await update.read(created.id)
    await assert.rejects(
      fixture.transaction(async (trx) => {
        await updateRegistrationData(created.id, update.data, trx)
        throw new RuntimeException('registration rollback')
      }),
      /registration rollback/
    )
    assert.deepEqual(await update.read(created.id), before)
    await fixture.transaction((trx) => updateRegistrationData(created.id, update.data, trx))
    assert.deepEqual(await update.read(created.id), update.expected)
  }
  // `delete` is optional; it is required only for the accountDeletion capability.
  if (fixture.adapter.delete) {
    const remove = fixture.adapter.delete.bind(fixture.adapter)
    await assert.rejects(
      fixture.transaction(async (trx) => {
        await remove(inactive.id, trx)
        assert.equal(await fixture.adapter.findById(inactive.id, trx), null)
        throw new RuntimeException('delete rollback')
      }),
      /delete rollback/
    )
    assert.ok(await fixture.adapter.findById(inactive.id), 'a rolled-back delete keeps the user')
    await fixture.transaction((trx) => remove(inactive.id, trx))
    assert.equal(await fixture.adapter.findById(inactive.id), null, 'delete removes the user')
    assert.equal(await fixture.adapter.findByEmail(inactiveEmail), null)
    // `delete` removes the user row, so its address can sign up again.
    const recreated = await fixture.transaction((trx) =>
      fixture.adapter.create(
        createAttrs({ email: inactiveEmail, password, unverifiedEmail: null }),
        trx
      )
    )
    assert.equal(recreated.email, inactiveEmail, 'delete frees the address for a new account')
    await fixture.transaction((trx) => remove(recreated.id, trx))
    assertSameUser(await fixture.adapter.findById(created.id), committedVerification)
  }
}

export type { AdapterContractFixture } from '../types_testing.ts'
