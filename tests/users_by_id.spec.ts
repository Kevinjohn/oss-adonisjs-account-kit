import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { afterFetch, afterFind, beforeFetch, beforeFind } from '@adonisjs/lucid/orm'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import * as sqlite from 'drizzle-orm/sqlite-core'
import { createDrizzleAdapter } from '../src/adapters/drizzle.ts'
import { createLucidAdapter, type LucidUsersAdapter } from '../src/adapters/lucid.ts'
import { createPrismaAdapter } from '../src/adapters/prisma.ts'
import { createSqlUsersAdapter, type SqlUsersAdapter } from '../src/adapters/sql.ts'
import type { Trx, UserId, UsersAdapter } from '../src/types.ts'
import { sqlTimestamp } from '../src/timestamps.ts'
import { useTestApp } from './helpers/app.ts'
import { createAppUsersTable } from './helpers/app_users_table.ts'
import { testEngine } from './helpers/dialect.ts'
import { insertUser, makeService, makeUsersAdapter } from './helpers/fakes.ts'
import LucidUser from './helpers/lucid_user.ts'
import SoftDeletingUser from './helpers/soft_deleting_user.ts'

class AppUser extends LucidUser {
  static table = 'app_users'
}

class SoftDeletingAppUser extends SoftDeletingUser {
  static table = 'app_users'
}

type UserQuery = ModelQueryBuilderContract<typeof LucidUser>

class FindScopedUser extends LucidUser {
  static table = 'app_users'

  @beforeFind()
  static hideSuspended(query: UserQuery) {
    query.whereNull('role')
  }
}

class FetchScopedUser extends LucidUser {
  static table = 'app_users'

  @beforeFetch()
  static hideSuspended(query: UserQuery) {
    query.whereNull('role')
  }
}

class MaskingUser extends LucidUser {
  static table = 'app_users'

  static mask(user: LucidUser) {
    user.email = `masked-${user.email}`
  }

  @afterFind()
  static maskOne(user: LucidUser) {
    this.mask(user)
  }

  @afterFetch()
  static maskAll(users: LucidUser[]) {
    for (const user of users) this.mask(user)
  }
}

const drizzleUsers = sqlite.sqliteTable('app_users', {
  id: sqlite.integer('id').primaryKey(),
  email: sqlite.text('email'),
  unverifiedEmail: sqlite.text('unverified_email'),
  password: sqlite.text('password'),
  emailVerifiedAt: sqlite.text('email_verified_at'),
})

const prismaUser = {
  name: 'app_users',
  fields: [
    { name: 'id', kind: 'scalar' },
    { name: 'email', kind: 'scalar' },
    { name: 'unverifiedEmail', dbName: 'unverified_email', kind: 'scalar' },
    { name: 'password', kind: 'scalar' },
    { name: 'emailVerifiedAt', dbName: 'email_verified_at', kind: 'scalar' },
  ],
}

test.group('batch user lookup', (group) => {
  const kit = useTestApp(group)
  group.each.setup(() => createAppUsersTable(kit, 'app_users'))

  /** Replace the table with one whose id column has another type. */
  const recreateUsersTable = async (idType: 'bigInteger' | 'uuid' | 'string') => {
    await kit.db.connection().schema.dropTable('app_users')
    await kit.db.connection().schema.createTable('app_users', (table) => {
      table[idType]('id').primary()
      table.string('email').notNullable()
      table.string('unverified_email').nullable()
      table.string('password').nullable()
      table.timestamp('email_verified_at').nullable()
    })
  }

  const addUser = async (values: { id?: UserId; role?: string } = {}): Promise<UserId> => {
    const email = `${randomUUID()}@example.test`
    await kit.db.table('app_users').insert({ email, ...values })
    const row = await kit.db.from('app_users').select('id').where('email', email).firstOrFail()
    return row.id
  }

  const countQueries = async (run: () => Promise<unknown>): Promise<number> => {
    const knex = kit.db.connection().getWriteClient()
    let queries = 0
    const onQuery = () => queries++
    knex.on('query', onQuery)
    try {
      await run()
    } finally {
      knex.removeListener('query', onQuery)
    }
    return queries
  }

  /** The ids `findById` finds, which the batch must find too. */
  const visibleTo = async (adapter: UsersAdapter, ids: UserId[]): Promise<UserId[]> => {
    const visible: UserId[] = []
    for (const id of ids) if (await adapter.findById(id)) visible.push(id)
    return visible
  }

  const adapters: Array<[string, () => LucidUsersAdapter | SqlUsersAdapter]> = [
    ['Lucid', () => createLucidAdapter(async () => AppUser)],
    ['SQL', () => createSqlUsersAdapter({ table: 'app_users', db: kit.db })],
    ['Drizzle', () => createDrizzleAdapter(drizzleUsers, { db: kit.db })],
    ['Prisma', () => createPrismaAdapter(prismaUser, { db: kit.db })],
  ]
  for (const [name, makeAdapter] of adapters)
    test(`the ${name} adapter reads a batch in one query and an empty batch in none`, async ({
      assert,
    }) => {
      const adapter = makeAdapter()
      const first = await addUser()
      const second = await addUser()
      const unknown = 900_000

      assert.equal(await countQueries(() => adapter.findByIds([])), 0)
      let found = new Map()
      const ids = [first, second, first, unknown]
      assert.equal(await countQueries(async () => (found = await adapter.findByIds(ids))), 1)
      assert.sameMembers([...found.keys()], [first, second])

      // More ids than one statement may bind are split over several queries.
      const many = Array.from({ length: 1000 }, (_, index) => unknown + index)
      assert.equal(
        await countQueries(async () => (found = await adapter.findByIds([...many, second]))),
        3
      )
      assert.deepEqual([...found.keys()], [second])
    })

  test('finds integer ids in every spelling findById accepts', async ({ assert }) => {
    const id = Number(await addUser())
    const spellings = [id, String(id), `00${id}`, ` ${id} `, id + 1, String(id + 1)]
    for (const [name, makeAdapter] of adapters) {
      const adapter = makeAdapter()
      const found = await adapter.findByIds(spellings)
      assert.deepEqual([...found.keys()], await visibleTo(adapter, spellings), name)
      assert.isTrue(found.has(id) && found.has(String(id)), name)
    }
  })

  test('finds bigint ids passed as numbers or strings', async ({ assert }) => {
    await recreateUsersTable('bigInteger')
    await addUser({ id: 5_000_000_000 })
    const adapter = createSqlUsersAdapter({ table: 'app_users', db: kit.db })
    const found = await adapter.findByIds([5_000_000_000, '5000000000', '5000000001'])
    assert.deepEqual([...found.keys()], [5_000_000_000, '5000000000'])
  })

  test('tells integers past the safe range apart', async ({ assert }) => {
    await recreateUsersTable('bigInteger')
    await addUser({ id: '9007199254740993' })
    const adapter = createSqlUsersAdapter({ table: 'app_users', db: kit.db })
    // SQLite returns this id rounded to its neighbour, which no user has.
    const found = await adapter.findByIds(['9007199254740992', '9007199254740993'])
    assert.deepEqual([...found.keys()], ['9007199254740993'])
  })

  for (const column of ['uuid', 'string'] as const)
    test(`finds UUIDs in a ${column} column in every spelling findById accepts`, async ({
      assert,
    }) => {
      await recreateUsersTable(column)
      const id = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
      await addUser({ id })
      const adapter = createSqlUsersAdapter({ table: 'app_users', db: kit.db })
      const ids = [id, id.toUpperCase(), randomUUID()]
      const found = await adapter.findByIds(ids)
      assert.deepEqual([...found.keys()], await visibleTo(adapter, ids))
      // Only a native UUID column folds case.
      if (testEngine === 'pg') assert.equal(found.has(id.toUpperCase()), column === 'uuid')
    })

  test('omits users hidden by soft deletes or by a model hook', async ({ assert }) => {
    await kit.db.connection().schema.alterTable('app_users', (table) => {
      table.timestamp('deleted_at').nullable()
    })
    const visible = await addUser()
    const deleted = await addUser()
    await kit.db
      .from('app_users')
      .where('id', deleted)
      .update({ deleted_at: sqlTimestamp(kit.db, DateTime.utc()) })
    const suspended = await addUser({ role: 'suspended' })

    const softDeleting = createLucidAdapter(async () => SoftDeletingAppUser)
    const afterDelete = await softDeleting.findByIds([visible, deleted])
    assert.deepEqual([...afterDelete.keys()], [visible])
    assert.isNull(await softDeleting.findById(deleted))

    for (const User of [FindScopedUser, FetchScopedUser]) {
      const adapter = createLucidAdapter(async () => User)
      const ids = [visible, suspended]
      const scoped = await adapter.findByIds(ids)
      assert.deepEqual([...scoped.keys()], await visibleTo(adapter, ids), User.name)
      assert.equal(scoped.has(suspended), User === FetchScopedUser)
    }
  })

  test('runs the model hooks that findById runs on each user', async ({ assert }) => {
    const ids = [await addUser(), await addUser()]
    const adapter = createLucidAdapter(async () => MaskingUser)
    const found = await adapter.findByIds(ids)
    for (const id of ids) {
      assert.match(found.get(id)!.email, /^masked-(?!masked)/)
      assert.deepEqual(found.get(id), (await adapter.findById(id))!)
    }
  })

  for (const [name, makeAdapter] of adapters)
    test(`a decorated ${name} adapter keeps its own findById rule in a batch`, async ({
      assert,
    }) => {
      const visible = await addUser()
      const hidden = await addUser()
      const base = makeAdapter()
      const plain = makeService(kit, { users: base, usersTable: undefined }).account
      let found = new Map()
      assert.equal(
        await countQueries(async () => (found = await plain.users.findByIds([visible, hidden]))),
        1,
        'the service uses the batch of an undecorated adapter'
      )
      assert.sameMembers([...found.keys()], [visible, hidden])

      const { account } = makeService(kit, {
        users: {
          ...base,
          findById: async (id, trx) => (id === hidden ? null : base.findById(id, trx)),
        },
      })
      found = await account.users.findByIds([visible, hidden])
      assert.deepEqual([...found.keys()], [visible])
    })

  test('the service falls back to findById once per distinct id in the same transaction', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const base = makeUsersAdapter(kit.db, kit.hash)
    const calls: Array<[UserId, Trx | undefined]> = []
    let running = 0
    const { account } = makeService(kit, {
      users: {
        ...base,
        async findById(id, trx) {
          calls.push([id, trx])
          assert.equal(++running, 1, 'lookups share one connection, so they run in turn')
          const found = await base.findById(id, trx)
          running--
          return found
        },
      },
    })

    const empty = await account.users.findByIds([])
    assert.equal(empty.size, 0)
    assert.lengthOf(calls, 0)
    await kit.db.transaction(async (trx) => {
      await trx.from('users').where('id', user.id).update({ email: 'batch@example.test' })
      const found = await account.users.findByIds([user.id, 900_000, user.id], trx)
      assert.deepEqual([...found.keys()], [user.id])
      assert.equal(found.get(user.id)?.email, 'batch@example.test')
      assert.deepEqual(
        calls.map(([id]) => id),
        [user.id, 900_000]
      )
      assert.isTrue(calls.every(([, received]) => received === trx))
    })
  })

  test('the service passes the batch and transaction to an adapter that implements it', async ({
    assert,
  }) => {
    const base = makeUsersAdapter(kit.db, kit.hash)
    const calls: unknown[][] = []
    const result = new Map()
    const { account } = makeService(kit, {
      users: {
        ...base,
        async findById() {
          throw new Error('the batch must not use findById')
        },
        async findByIds(...args) {
          calls.push(args)
          return result
        },
      },
    })
    await kit.db.transaction(async (trx) => {
      assert.strictEqual(await account.users.findByIds([1, 2], trx), result)
      assert.deepEqual(calls, [[[1, 2], trx]])
    })
  })
})
