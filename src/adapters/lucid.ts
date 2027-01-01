import type {
  LucidModelRow,
  LucidAdapterOptions,
  LucidUsersAdapter,
  LucidModelLoader,
} from '../types_lucid_adapter.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { LucidModel, ModelAdapterOptions, ModelObject } from '@adonisjs/lucid/types/model'
import { E_ACCOUNT_KIT_INVALID_CONFIGURATION } from '../errors.ts'
import { normalizeEmail } from '../email.ts'
import { freezeResolved } from '../config_freeze.ts'
import { findUsersByIds } from '../users_by_id.ts'
import type { AccountUser, Trx, UserId, UsersAdapterMetadata } from '../types.ts'

export type { UsersAdapterMetadata } from '../types.ts'

type Query = {
  where(column: string, value: unknown): Query
  where(column: string, operator: string, value: unknown): Query
  whereIn(column: string, values: unknown[]): Query
  select(...columns: string[]): Query
  orderBy(column: string, direction: 'asc' | 'desc'): Query
  limit(value: number): Query
  exec(): Promise<LucidModelRow[]>
  first(): Promise<LucidModelRow | null>
  pojo(): { exec(): Promise<ModelObject[]> }
  clientOptions: ModelAdapterOptions
}

type AccountModel = LucidModel & {
  new (): LucidModelRow
  boot(): void
}

function toAccountUser(user: LucidModelRow): AccountUser {
  return {
    id: user.id,
    email: user.email,
    unverifiedEmail: user.unverifiedEmail,
    hasPassword: user.password !== null,
    emailVerifiedAt: user.emailVerifiedAt,
  }
}

function query(User: AccountModel, trx?: Trx): Query {
  const createQuery = User.query as unknown as (options?: { client?: Trx }) => Query
  return createQuery.call(User, trx ? { client: trx } : undefined)
}

// Columns the package owns. A registration mapper may not write them under any attribute name.
const protectedColumns: Record<string, string> = {
  id: 'id',
  email: 'email',
  unverifiedEmail: 'unverified_email',
  password: 'password',
  emailVerifiedAt: 'email_verified_at',
  role: 'role',
  credentialsChangedAt: 'credentials_changed_at',
}

/** The model attributes that write a protected column, including aliases under another name. */
function protectedAttributes(User: AccountModel): string[] {
  const columns = new Set(Object.values(protectedColumns))
  const attributes = new Set(Object.keys(protectedColumns))
  for (const [attribute, definition] of User.$columnsDefinitions)
    if (columns.has(definition.columnName)) attributes.add(attribute)
  return [...attributes]
}

function snapshotProtected(user: LucidModelRow, attributes: string[]): unknown[] {
  const values = user as unknown as Record<string, unknown>
  return attributes.map((attribute) => values[attribute])
}

function assertSafeRegistrationMapping(
  user: LucidModelRow,
  attributes: string[],
  before: unknown[]
): void {
  const after = snapshotProtected(user, attributes)
  if (after.some((value, index) => value !== before[index])) {
    throw new InvalidArgumentsException(
      'account_kit: mapRegistrationData cannot assign id, email, unverifiedEmail, password, emailVerifiedAt, credentialsChangedAt, or role'
    )
  }
}

/**
 * Build the package-maintained adapter around an application-owned Lucid model loader.
 * The loader runs only when an adapter operation needs the model, so application models
 * are never imported as a package side effect.
 *
 * On SQLite, Lucid stores a `DateTime` column as the value's wall time without an offset and
 * reads it back in the process zone, so this adapter converts `email_verified_at` to the process
 * zone before saving, the encoding Lucid's own `autoCreate` and `autoUpdate` timestamps get. This
 * is intended. The SQL, Drizzle and Prisma adapters write ISO 8601 UTC instead, so moving one
 * SQLite users table from this adapter to another needs a conversion of the stored values. The
 * hour that repeats when clocks go back is ambiguous in this encoding.
 *
 * @example
 * ```ts
 * import { createLucidAdapter } from '@kevinjohn/adonisjs-account-kit/adapters/lucid'
 *
 * const users = createLucidAdapter(async () => (await import('#models/user')).default)
 * ```
 */
export function createLucidAdapter<Model extends LucidModelRow>(
  loadModel: LucidModelLoader<Model>,
  options: LucidAdapterOptions<Model> = {}
): LucidUsersAdapter {
  return new LucidUsersAdapterInstance(loadModel, options)
}

class LucidUsersAdapterInstance<Model extends LucidModelRow> implements LucidUsersAdapter {
  #loadModel: LucidModelLoader<Model>
  #options: LucidAdapterOptions<Model>
  #modelPromise?: Promise<{ User: AccountModel; metadata: UsersAdapterMetadata }>

  declare hashPassword?: LucidUsersAdapter['hashPassword']
  declare setPasswordHash?: LucidUsersAdapter['setPasswordHash']

  constructor(loadModel: LucidModelLoader<Model>, options: LucidAdapterOptions<Model>) {
    this.#loadModel = loadModel
    this.#options = options
    const hashPassword =
      options.hashPassword ??
      (options.verifyPassword
        ? undefined
        : async (password: string): Promise<string> => {
            const { default: hash } = await import('@adonisjs/core/services/hash')
            return hash.make(password)
          })
    if (hashPassword) {
      this.hashPassword = hashPassword
      this.setPasswordHash = async (id, passwordHash, trx) => {
        await this.#writeHash(id, passwordHash, trx)
      }
    }
  }

  #resolveUserModel(): Promise<{ User: AccountModel; metadata: UsersAdapterMetadata }> {
    const loadModel = this.#loadModel
    this.#modelPromise ??= Promise.resolve()
      .then(loadModel)
      .then((model) => {
        const User = model as unknown as AccountModel
        return { User, metadata: freezeResolved(this.#readUserModelMetadata(User)) }
      })
      .catch((error) => {
        this.#modelPromise = undefined
        throw error
      })
    return this.#modelPromise
  }

  async #loadUserModel(): Promise<AccountModel> {
    const { User } = await this.#resolveUserModel()
    return User
  }

  #readUserModelMetadata(User: AccountModel): UsersAdapterMetadata {
    User.boot()

    if (User.connection) {
      throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
        'model.connection',
        'account_kit: Lucid user models must use the default database connection'
      )
    }

    const primaryKey = User.primaryKey
    const physicalPrimaryKey = User.$getColumn(primaryKey)?.columnName
    if (primaryKey !== 'id' || physicalPrimaryKey !== 'id') {
      throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
        'model.primaryKey',
        'account_kit: Lucid user models must use the id attribute mapped to the id column'
      )
    }
    for (const [attribute, column] of [
      ['email', 'email'],
      ['unverifiedEmail', 'unverified_email'],
      ['password', 'password'],
      ['emailVerifiedAt', 'email_verified_at'],
    ] as const) {
      if (User.$getColumn(attribute)?.columnName !== column) {
        throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
          `model.columns.${attribute}`,
          `account_kit: Lucid user models must use the ${attribute} attribute mapped to the ${column} column`
        )
      }
    }
    if (!User.table)
      throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
        'model.table',
        'account_kit: Lucid user model must define a table'
      )

    return {
      table: User.table,
      primaryKey: 'id',
      ...(this.#options.emailConstraint ? { emailConstraint: this.#options.emailConstraint } : {}),
    }
  }

  async #getByColumn(builder: Query, column: string, value: unknown) {
    return builder.where(column, value).first()
  }

  async #updateUser(id: UserId, trx: Trx, change: (user: LucidModelRow) => void): Promise<void> {
    const User = await this.#loadUserModel()
    const user = await this.#getByColumn(query(User, trx), 'id', id)
    if (!user) return
    change(user)
    user.useTransaction(trx)
    await user.save()
  }

  // A ready hash is written with a query, not the model, so the model's hashing hook never sees it.
  async #writeHash(id: UserId, passwordHash: string, trx: Trx): Promise<void> {
    const User = await this.#loadUserModel()
    const update = (
      User.query as unknown as (options: { client: Trx }) => {
        where(column: string, value: unknown): { update(values: object): Promise<unknown> }
      }
    ).call(User, { client: trx })
    await update.where('id', id).update({ password: passwordHash })
  }

  resolveMetadata: LucidUsersAdapter['resolveMetadata'] = async () => {
    const { metadata } = await this.#resolveUserModel()
    return metadata
  }

  findByEmail: LucidUsersAdapter['findByEmail'] = async (email, trx) => {
    const user = await this.#getByColumn(
      query(await this.#loadUserModel(), trx),
      'email',
      normalizeEmail(email)
    )
    return user ? toAccountUser(user) : null
  }

  findById: LucidUsersAdapter['findById'] = async (id, trx) => {
    const user = await this.#getByColumn(query(await this.#loadUserModel(), trx), 'id', id)
    return user ? toAccountUser(user) : null
  }

  // A method, not a property: spreading the adapter to override `findById` must not copy the batch.
  async findByIds(ids: readonly UserId[], trx?: Trx): Promise<Map<UserId, AccountUser>> {
    return findUsersByIds(ids, {
      findMany: async (batch) => {
        const User = await this.#loadUserModel()
        const listing = query(User, trx).whereIn('id', batch)
        // Run the find hooks, as `findById` does. Plain rows keep Lucid from adding its fetch hooks.
        await User.$hooks.runner('before:find').run(listing)
        const rows = await listing.pojo().exec()
        const users = User.$createMultipleFromAdapterResult(rows, {}, listing.clientOptions)
        for (const user of users) await User.$hooks.runner('after:find').run(user)
        return users.map(toAccountUser)
      },
      findById: (id) => this.findById(id, trx),
    })
  }

  listVisibleIds: NonNullable<LucidUsersAdapter['listVisibleIds']> = async (after, limit) => {
    const listing = query(await this.#loadUserModel())
    if (after !== undefined) listing.where('id', '>', after)
    const users = await listing.select('id').orderBy('id', 'asc').limit(limit).exec()
    return users.map(({ id }) => id)
  }

  create: LucidUsersAdapter['create'] = async (attrs, trx) => {
    const User = await this.#loadUserModel()
    const user = new User() as unknown as LucidModelRow
    const attributes = protectedAttributes(User)
    const before = snapshotProtected(user, attributes)

    if (attrs.registrationData !== undefined) {
      if (!this.#options.mapRegistrationData) {
        throw new InvalidArgumentsException(
          'account_kit: registrationData requires mapRegistrationData'
        )
      }
      await this.#options.mapRegistrationData(attrs.registrationData, user as Model)
      assertSafeRegistrationMapping(user, attributes, before)
    }

    user.email = normalizeEmail(attrs.email)
    user.unverifiedEmail =
      attrs.unverifiedEmail === null ? null : normalizeEmail(attrs.unverifiedEmail)
    user.password = attrs.passwordHash === undefined ? attrs.password : null
    user.emailVerifiedAt = null
    user.useTransaction(trx)
    await user.save()
    if (attrs.passwordHash !== undefined) {
      await this.#writeHash(user.id, attrs.passwordHash, trx)
      user.password = attrs.passwordHash
    }
    return toAccountUser(user)
  }

  setPassword: LucidUsersAdapter['setPassword'] = async (id, password, trx) => {
    await this.#updateUser(id, trx, (user) => {
      user.password = password
    })
  }

  setEmail: LucidUsersAdapter['setEmail'] = async (id, email, trx) => {
    await this.#updateUser(id, trx, (user) => {
      user.email = normalizeEmail(email)
    })
  }

  setUnverifiedEmail: LucidUsersAdapter['setUnverifiedEmail'] = async (id, email, trx) => {
    await this.#updateUser(id, trx, (user) => {
      user.unverifiedEmail = email === null ? null : normalizeEmail(email)
    })
  }

  updateRegistrationData: NonNullable<LucidUsersAdapter['updateRegistrationData']> = async (
    id,
    data,
    trx
  ) => {
    if (!this.#options.mapRegistrationData)
      throw new InvalidArgumentsException(
        'account_kit: registrationData requires mapRegistrationData'
      )
    const User = await this.#loadUserModel()
    const user = await this.#getByColumn(query(User, trx), 'id', id)
    if (!user) return
    const attributes = protectedAttributes(User)
    const before = snapshotProtected(user, attributes)
    await this.#options.mapRegistrationData(data, user as Model)
    assertSafeRegistrationMapping(user, attributes, before)
    user.useTransaction(trx)
    await user.save()
  }

  /**
   * Lucid writes MySQL and SQLite timestamps as the value's wall time without an offset. mysql2
   * with the required `timezone: 'Z'` reads MySQL back as UTC; Lucid reads SQLite back in the
   * process zone, so SQLite gets local wall time. See `createLucidAdapter` for what that means
   * when switching adapters over one SQLite table.
   */
  markEmailVerified: LucidUsersAdapter['markEmailVerified'] = async (id, at, trx) => {
    await this.#updateUser(id, trx, (user) => {
      user.unverifiedEmail = null
      user.emailVerifiedAt =
        trx.dialect.name === 'mysql'
          ? at.toUTC()
          : ['better-sqlite3', 'sqlite3'].includes(trx.dialect.name)
            ? at.toLocal()
            : at
    })
  }

  verifyPassword: LucidUsersAdapter['verifyPassword'] = async (id, password, trx) => {
    const user = await this.#getByColumn(query(await this.#loadUserModel(), trx), 'id', id)
    if (typeof user?.password !== 'string') return false
    if (this.#options.verifyPassword) return this.#options.verifyPassword(user.password, password)
    const { default: hash } = await import('@adonisjs/core/services/hash')
    return hash.verify(user.password, password)
  }

  delete: NonNullable<LucidUsersAdapter['delete']> = async (id, trx) => {
    const user = await this.#getByColumn(query(await this.#loadUserModel(), trx), 'id', id)
    if (!user) return
    user.useTransaction(trx)
    if (typeof user.forceDelete === 'function') await user.forceDelete()
    else await user.delete()
  }
}

export type {
  LucidModelRow,
  LucidAdapterOptions,
  LucidCreateAttributes,
  LucidUsersAdapter,
  LucidModelLoader,
} from '../types_lucid_adapter.ts'
