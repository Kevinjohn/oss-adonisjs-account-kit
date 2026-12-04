import { RuntimeException } from '@adonisjs/core/exceptions'
import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    // Both Lucid SQLite clients; the package's own dialect helper is not importable from here.
    const sqlite = ['better-sqlite3', 'sqlite3'].includes(this.db.dialect.name)
    if (sqlite) {
      // ALTER COLUMN ... DROP NOT NULL needs SQLite 3.53, bundled from better-sqlite3 12.10.
      const [{ version }] = await this.db.rawQuery('select sqlite_version() as version')
      const [major, minor] = String(version).split('.').map(Number)
      if (major < 3 || (major === 3 && minor < 53))
        throw new RuntimeException(
          'account_kit: SQLite ' +
            version +
            ' cannot make the users password column nullable; upgrade better-sqlite3 to 12.10 or later (SQLite 3.53)'
        )
    }
    this.schema.alterTable(this.tableName, (table) => {
      table.timestamp('email_verified_at', { useTz: true, precision: 3 }).nullable()
      table.string('unverified_email', 254).nullable()
      // Milliseconds: two credential changes within one second must give different revisions.
      table.timestamp('credentials_changed_at', { useTz: true, precision: 3 }).nullable()
    })
    if (sqlite) {
      this.defer(async (db) => {
        await db
          .rawQuery('ALTER TABLE ?? ALTER COLUMN ?? DROP NOT NULL', [this.tableName, 'password'])
          .exec()
      })
    } else {
      this.schema.alterTable(this.tableName, (table) => {
        table.string('password').nullable().alter()
      })
    }
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('credentials_changed_at')
      table.dropColumn('unverified_email')
      table.dropColumn('email_verified_at')
    })
  }
}
