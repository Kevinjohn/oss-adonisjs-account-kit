import { AssertionError } from 'node:assert'
import { test } from '@japa/runner'
import { column } from '@adonisjs/lucid/orm'
import { DateTime } from 'luxon'
import { createLucidAdapter } from '../src/adapters/lucid.ts'
import {
  E_ACCOUNT_KIT_INVALID_CONFIGURATION,
  E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED,
} from '../src/errors.ts'
import { transaction } from '../src/db.ts'
import { sqlTimestamp } from '../src/timestamps.ts'
import type { Trx, UsersAdapter } from '../src/types.ts'
import type { AdapterContractFixture } from '../src/testing/adapter_contract.ts'
import { usersAdapterContract } from '../src/testing/adapter_contract.ts'
import LucidUser from './helpers/lucid_user.ts'
import { useTestApp } from './helpers/app.ts'
import { contractFixture as sharedContractFixture } from './helpers/adapter_contract_fixture.ts'

test.group('maintained Lucid adapter', (group) => {
  const kit = useTestApp(group)

  group.setup(async () => {
    await kit.db.connection().schema.alterTable('users', (table) => {
      table.string('full_name').notNullable()
      table.string('role').nullable()
    })
  })

  group.each.setup(() => {
    LucidUser.hashCalls = 0
  })

  test('shares a model load, retries failures and caches successful metadata inspection', async ({
    assert,
  }) => {
    let loads = 0
    let inspected = 0
    class MeasuredUser extends LucidUser {
      static table = 'users'

      static override $getColumn(name: string) {
        inspected++
        return super.$getColumn(name)
      }
    }
    const failure = new Error('Model loader unavailable')
    const adapter = createLucidAdapter(async () => {
      if (++loads === 1) throw failure
      return MeasuredUser
    })
    for (const result of await Promise.allSettled([adapter.resolveMetadata(), adapter.findById(1)]))
      assert.deepEqual(result, { status: 'rejected', reason: failure })
    assert.equal(loads, 1)

    const metadata = await adapter.resolveMetadata()
    assert.deepEqual(metadata, { table: 'users', primaryKey: 'id' })
    assert.isAbove(inspected, 0)
    const previousInspections = inspected
    assert.strictEqual(await adapter.resolveMetadata(), metadata)
    assert.equal(inspected, previousInspections)
    assert.equal(loads, 2)
  })

  test('package locking passes the adapter contract when a valid adapter takes no lock', async ({
    assert,
  }) => {
    const lucidAdapter = createLucidAdapter(async () => LucidUser, {
      mapRegistrationData(data, user) {
        const registration = data as { fullName?: unknown }
        if (typeof registration.fullName !== 'string') {
          throw new Error('fullName is required')
        }
        user.fullName = registration.fullName
      },
      verifyPassword: async (stored, password) => stored === `hashed:${password}`,
    })
    const adapter: UsersAdapter = {
      ...lucidAdapter,
      async findById(id, trx) {
        // Deliberately omit the legacy third argument; the package owns row locking.
        return lucidAdapter.findById(id, trx)
      },
      // A spread omits the batch, so name it to check it here.
      findByIds: (ids, trx) => lucidAdapter.findByIds(ids, trx),
    }
    const metadata = await lucidAdapter.resolveMetadata()
    assert.deepEqual(metadata, { table: 'users', primaryKey: 'id' })

    const contractFixture: AdapterContractFixture = sharedContractFixture(kit, adapter, {
      registrationData: { fullName: 'Contract User' },
    })

    await usersAdapterContract(contractFixture)()

    assert.equal(
      LucidUser.hashCalls,
      6,
      'each create, duplicate create, rolled-back create, re-create after delete, and both setPassword calls hash once'
    )

    const brokenAdapter = (overrides: Partial<UsersAdapter>): UsersAdapter => ({
      ...adapter,
      ...overrides,
    })
    const rejectsBrokenAdapter = (broken: UsersAdapter, suffix: string) =>
      assert.rejects(
        () =>
          usersAdapterContract({
            ...contractFixture,
            adapter: broken,
            emailPrefix: `broken-${suffix}-${Date.now()}`,
          })(),
        AssertionError
      )

    const verificationShadows = new WeakMap<Trx, { id: number | string; at: DateTime }>()
    await rejectsBrokenAdapter(
      brokenAdapter({
        async markEmailVerified(id, at, trx) {
          verificationShadows.set(trx, { id, at })
        },
        async findById(id, trx) {
          const user = await adapter.findById(id, trx)
          const shadow = trx ? verificationShadows.get(trx) : undefined
          return user && shadow?.id === id ? { ...user, emailVerifiedAt: shadow.at } : user
        },
      }),
      'non-persisting-verification-setter'
    )
    await rejectsBrokenAdapter(brokenAdapter({ async setEmail() {} }), 'no-op-email-setter')
    await rejectsBrokenAdapter(
      brokenAdapter({
        async setEmail(id, email, trx) {
          await adapter.setEmail(id, email, trx)
          await trx.from('users').where('id', id).update({ email: email.trim().toUpperCase() })
        },
      }),
      'non-normalizing-email-setter'
    )
    await rejectsBrokenAdapter(
      brokenAdapter({
        listVisibleIds: (_after, limit) => adapter.listVisibleIds!(undefined, limit),
      }),
      'listing-ignores-after'
    )
    await rejectsBrokenAdapter(
      brokenAdapter({ findByIds: (ids) => lucidAdapter.findByIds(ids) }),
      'batch-ignores-trx'
    )
    await rejectsBrokenAdapter(
      brokenAdapter({
        async findByIds(ids, trx) {
          const found = await lucidAdapter.findByIds(ids, trx)
          return new Map([...found.values()].map((user) => [user.id, user]))
        },
      }),
      'batch-keyed-by-stored-id'
    )
    await rejectsBrokenAdapter(
      brokenAdapter({
        async findByIds(ids, trx) {
          const found = await lucidAdapter.findByIds(ids, trx)
          return new Map(ids.map((id) => [id, found.get(id)!]))
        },
      }),
      'batch-keeps-unknown-ids'
    )
    await rejectsBrokenAdapter(
      brokenAdapter({
        resolveMetadata: async () => ({ table: 'password_reset_tokens', primaryKey: 'id' }),
      }),
      'metadata-wrong-table'
    )
    // An adapter that checks for the address itself and throws the package's error conforms.
    await usersAdapterContract({
      ...contractFixture,
      adapter: brokenAdapter({
        async create(attributes, trx) {
          if (await adapter.findByEmail(attributes.email, trx))
            throw new E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED()
          return adapter.create(attributes, trx)
        },
      }),
      emailPrefix: `prechecked-${Date.now()}`,
    })()
  })

  test('physically deletes plain models and ignores missing users', async ({ assert }) => {
    const user = await LucidUser.create({
      email: 'plain-delete@example.test',
      password: null,
      unverifiedEmail: null,
      emailVerifiedAt: null,
      fullName: 'Plain User',
    })
    const adapter = createLucidAdapter(async () => LucidUser)
    await transaction(kit.db, (trx) => adapter.delete!(user.id, trx))
    assert.isNull(await kit.db.from('users').where('id', user.id).first())
    await transaction(kit.db, (trx) => adapter.delete!(user.id, trx))
  })

  test('maps only trusted registration fields before controlled account fields', async ({
    assert,
  }) => {
    const adapter = createLucidAdapter(async () => LucidUser, {
      emailConstraint: 'users_account_email_unique',
      mapRegistrationData(data, user) {
        assert.isObject(data)
        const registration = data as { fullName?: unknown }
        if (typeof registration.fullName !== 'string') {
          throw new Error('fullName is required')
        }
        user.fullName = registration.fullName
      },
      verifyPassword: async (stored, password) => stored === `hashed:${password}`,
    })
    assert.deepEqual(await adapter.resolveMetadata(), {
      table: 'users',
      primaryKey: 'id',
      emailConstraint: 'users_account_email_unique',
    })

    const user = await transaction(kit.db, (trx) =>
      adapter.create(
        {
          email: '  Ada@Example.Test ',
          password: 'controlled-password',
          unverifiedEmail: null,
          registrationData: {
            fullName: 'Ada Lovelace',
            id: 900,
            email: 'attacker@example.test',
            password: 'untrusted-password',
            emailVerifiedAt: null,
          },
        },
        trx
      )
    )

    const row = await kit.db.from('users').where('id', user.id).first()
    assert.equal(user.email, 'ada@example.test')
    assert.equal(row.id, user.id)
    assert.equal(row.email, 'ada@example.test')
    assert.equal(row.password, 'hashed:controlled-password')
    assert.equal(row.full_name, 'Ada Lovelace')
    assert.isNull(user.emailVerifiedAt)
  })

  test('rejects registration data without an explicit trusted mapper', async ({ assert }) => {
    const adapter = createLucidAdapter(async () => LucidUser)
    await assert.rejects(
      () =>
        transaction(kit.db, (trx) =>
          adapter.create(
            {
              email: 'missing-mapper@example.test',
              password: 'password',
              unverifiedEmail: null,
              registrationData: { fullName: 'Grace Hopper' },
            },
            trx
          )
        ),
      /registrationData requires mapRegistrationData/
    )
    assert.isNull(await adapter.findByEmail('missing-mapper@example.test'))
  })

  test('rejects a registration mapper that assigns a package controlled column', async ({
    assert,
  }) => {
    const assignments: Array<(user: Record<string, unknown>) => void> = [
      (user) => {
        user.role = 'admin'
      },
      (user) => {
        user.credentialsChangedAt = DateTime.utc()
      },
    ]
    for (const [index, assign] of assignments.entries()) {
      const adapter = createLucidAdapter(async () => LucidUser, {
        mapRegistrationData(_data, user) {
          assign(user as unknown as Record<string, unknown>)
        },
      })
      const email = `role-mapper-${index}@example.test`
      await assert.rejects(
        () =>
          transaction(kit.db, (trx) =>
            adapter.create(
              { email, password: 'password', unverifiedEmail: null, registrationData: {} },
              trx
            )
          ),
        /cannot assign id, email, unverifiedEmail, password, emailVerifiedAt, credentialsChangedAt, or role/
      )
      assert.isNull(await adapter.findByEmail(email))
    }
  })

  test('rejects a registration mapper that writes a package controlled column under another attribute', async ({
    assert,
  }) => {
    class AliasedUser extends LucidUser {
      static table = 'users'

      @column({ columnName: 'role' })
      declare accessLevel: string | null

      @column.dateTime({ columnName: 'credentials_changed_at' })
      declare revisedAt: DateTime | null
    }
    const assignments: Array<(user: AliasedUser) => void> = [
      (user) => {
        user.accessLevel = 'admin'
      },
      (user) => {
        user.revisedAt = DateTime.utc()
      },
    ]
    const ordinary = createLucidAdapter(async () => AliasedUser, {
      mapRegistrationData(data, user) {
        user.fullName = (data as { fullName: string }).fullName
      },
    })
    const existing = await transaction(kit.db, (trx) =>
      ordinary.create(
        {
          email: 'alias-existing@example.test',
          password: 'password',
          unverifiedEmail: null,
          registrationData: { fullName: 'First Name' },
        },
        trx
      )
    )
    for (const [index, assign] of assignments.entries()) {
      const adapter = createLucidAdapter(async () => AliasedUser, {
        mapRegistrationData(_data, user) {
          assign(user as AliasedUser)
        },
      })
      const email = `alias-mapper-${index}@example.test`
      await assert.rejects(
        () =>
          transaction(kit.db, (trx) =>
            adapter.create(
              { email, password: 'password', unverifiedEmail: null, registrationData: {} },
              trx
            )
          ),
        /cannot assign id, email, unverifiedEmail, password, emailVerifiedAt, credentialsChangedAt, or role/
      )
      assert.isNull(await adapter.findByEmail(email))

      await assert.rejects(
        () => transaction(kit.db, (trx) => adapter.updateRegistrationData!(existing.id, {}, trx)),
        /cannot assign id, email, unverifiedEmail, password, emailVerifiedAt, credentialsChangedAt, or role/
      )
      const row = await kit.db.from('users').where('id', existing.id).firstOrFail()
      assert.isNull(row.role)
      assert.isNull(row.credentials_changed_at)
    }

    await transaction(kit.db, (trx) =>
      ordinary.updateRegistrationData!(existing.id, { fullName: 'Aliased Name' }, trx)
    )
    const row = await kit.db.from('users').where('id', existing.id).firstOrFail()
    assert.equal(row.full_name, 'Aliased Name')
  })

  test('profile mapping persists configured fields and rejects protected writes', async ({
    assert,
  }) => {
    const adapter = createLucidAdapter(async () => LucidUser, {
      mapRegistrationData(data, user) {
        user.fullName = (data as { fullName: string }).fullName
      },
    })
    const user = await transaction(kit.db, (trx) =>
      adapter.create(
        {
          email: 'profile@example.test',
          password: 'password123',
          unverifiedEmail: null,
          registrationData: { fullName: 'First Name' },
        },
        trx
      )
    )
    await transaction(kit.db, (trx) =>
      adapter.updateRegistrationData!(user.id, { fullName: 'New Name' }, trx)
    )
    let row = await kit.db.from('users').where('id', user.id).first()
    assert.equal(row.full_name, 'New Name')
    assert.equal(row.email, user.email)

    const unsafe = createLucidAdapter(async () => LucidUser, {
      mapRegistrationData(_data, model) {
        model.role = 'admin'
      },
    })
    await assert.rejects(
      () => transaction(kit.db, (trx) => unsafe.updateRegistrationData!(user.id, {}, trx)),
      /cannot assign id, email, unverifiedEmail, password, emailVerifiedAt, credentialsChangedAt, or role/
    )
    row = await kit.db.from('users').where('id', user.id).first()
    assert.equal(row.full_name, 'New Name')
    assert.isNull(row.role)
  })

  test('loader, model boot and application callback failures preserve their identities', async ({
    assert,
  }) => {
    const loaderFault = new Error('Lucid model loader failed')
    let loads = 0
    const lazy = createLucidAdapter(async () => {
      loads++
      throw loaderFault
    })
    assert.equal(loads, 0)
    assert.strictEqual(await lazy.resolveMetadata().catch((caught: unknown) => caught), loaderFault)
    assert.equal(loads, 1)
    const bootFault = new Error('Lucid model boot failed')
    class BrokenBootUser extends LucidUser {
      static boot() {
        throw bootFault
      }
    }
    const broken = createLucidAdapter(async () => BrokenBootUser)
    assert.strictEqual(await broken.resolveMetadata().catch((caught: unknown) => caught), bootFault)
    const mapperFault = new Error('Lucid registration mapper failed')
    const mapped = createLucidAdapter(async () => LucidUser, {
      mapRegistrationData: () => {
        throw mapperFault
      },
    })
    const error = await transaction(kit.db, (trx) =>
      mapped.create(
        {
          email: 'callback-fault@example.test',
          password: null,
          unverifiedEmail: null,
          registrationData: {},
        },
        trx
      )
    ).catch((caught: unknown) => caught)
    assert.strictEqual(error, mapperFault)
  })

  test('rejects named connections and physical primary keys other than id', async ({ assert }) => {
    class NamedConnectionUser extends LucidUser {
      static connection = 'tenant'
    }
    class AlternatePrimaryKeyUser extends LucidUser {
      static primaryKey = 'userId'
    }

    class MissingTableUser extends LucidUser {
      static boot() {
        super.boot()
        this.table = ''
      }
    }
    for (const [Model, field, message] of [
      [
        NamedConnectionUser,
        'model.connection',
        'account_kit: Lucid user models must use the default database connection',
      ],
      [
        AlternatePrimaryKeyUser,
        'model.primaryKey',
        'account_kit: Lucid user models must use the id attribute mapped to the id column',
      ],
      [MissingTableUser, 'model.table', 'account_kit: Lucid user model must define a table'],
    ] as const) {
      let loaded = false
      const adapter = createLucidAdapter(async () => {
        loaded = true
        return Model
      })
      assert.isFalse(loaded)
      const error = await adapter.resolveMetadata().catch((caught: unknown) => caught)
      assert.isTrue(loaded)
      assert.instanceOf(error, E_ACCOUNT_KIT_INVALID_CONFIGURATION)
      assert.equal(
        (error as InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>).code,
        'E_ACCOUNT_KIT_INVALID_CONFIGURATION'
      )
      assert.equal((error as InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>).field, field)
      assert.equal((error as Error).message, message)
      assert.isUndefined((error as Error).cause)
    }
  })

  test('diagnoses a user model whose pending email maps to an unsupported column', async ({
    assert,
  }) => {
    class AlternatePendingColumnUser extends LucidUser {
      @column({ columnName: 'pending_email' })
      declare unverifiedEmail: string | null
    }
    const adapter = createLucidAdapter(async () => AlternatePendingColumnUser)
    const error = await adapter.resolveMetadata().catch((caught: unknown) => caught)
    assert.instanceOf(error, E_ACCOUNT_KIT_INVALID_CONFIGURATION)
    assert.equal(
      (error as InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>).code,
      'E_ACCOUNT_KIT_INVALID_CONFIGURATION'
    )
    assert.equal(
      (error as InstanceType<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>).field,
      'model.columns.unverifiedEmail'
    )
    assert.equal(
      (error as Error).message,
      'account_kit: Lucid user models must use the unverifiedEmail attribute mapped to the unverified_email column'
    )
    assert.isUndefined((error as Error).cause)
  })
})

test.group('identity creation contract', (group) => {
  const kit = useTestApp(group)

  test('creates an inactive account with a pending email and no local password', async ({
    assert,
  }) => {
    const adapter = createLucidAdapter(async () => LucidUser)
    const user = await transaction(kit.db, (trx) =>
      adapter.create(
        {
          email: '  Pending@Example.Test ',
          unverifiedEmail: ' Pending@Example.Test ',
          password: null,
        },
        trx
      )
    )
    assert.equal(user.email, 'pending@example.test')
    assert.equal(user.unverifiedEmail, 'pending@example.test')
    assert.isFalse(user.hasPassword)
    assert.isNull(user.emailVerifiedAt)
    const row = await kit.db.from('users').where('id', user.id).first()
    assert.equal(row.unverified_email, 'pending@example.test')
    assert.isNull(row.password)
  })

  test('pins the SQLite email_verified_at encoding: Lucid local wall time, SQL adapter ISO UTC', async ({
    assert,
  }) => {
    const previous = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      const adapter = createLucidAdapter(async () => LucidUser)
      const user = await transaction(kit.db, (trx) =>
        adapter.create(
          { email: 'encoding@example.test', unverifiedEmail: null, password: null },
          trx
        )
      )
      const at = DateTime.utc(2026, 7, 1, 10, 0, 0)
      await transaction(kit.db, (trx) => adapter.markEmailVerified(user.id, at, trx))
      const row = await kit.db.from('users').where('id', user.id).firstOrFail()
      assert.equal(row.email_verified_at, '2026-07-01 06:00:00')
      assert.equal(sqlTimestamp(kit.db.connection(), at), '2026-07-01T10:00:00.000Z')
    } finally {
      if (previous === undefined) delete process.env.TZ
      else process.env.TZ = previous
    }
  }).tags(['@sqlite'])

  test('a verification time round-trips outside UTC', async ({ assert }) => {
    const previous = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      const adapter = createLucidAdapter(async () => LucidUser)
      const user = await transaction(kit.db, (trx) =>
        adapter.create({ email: 'zone@example.test', unverifiedEmail: null, password: null }, trx)
      )
      const at = DateTime.utc(2026, 7, 1, 10, 0, 0)
      await transaction(kit.db, (trx) => adapter.markEmailVerified(user.id, at, trx))
      const read = await adapter.findById(user.id)
      assert.equal(read?.emailVerifiedAt?.toMillis(), at.toMillis())
    } finally {
      if (previous === undefined) delete process.env.TZ
      else process.env.TZ = previous
    }
  })
})
